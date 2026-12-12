import { ImportError } from "./model";
// Only read the directory and matching CSV. Never extract paths or load other health files.
export const maxCsvBytes = 8 * 1024 * 1024;

async function bytes(blob: Blob, offset: number, size: number) {
  if (offset < 0 || offset + size > blob.size) throw new ImportError("The ZIP is incomplete.");
  return new DataView(await blob.slice(offset, offset + size).arrayBuffer());
}

function directoryEnd(tail: DataView) {
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (
      tail.getUint32(i, true) === 0x06054b50 &&
      i + 22 + tail.getUint16(i + 20, true) === tail.byteLength
    )
      return i;
  }
  throw new ImportError("Couldn’t open this ZIP. Try the unzipped SPORT.csv file.");
}

function checksum(data: Uint8Array) {
  let crc = -1;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ -1) >>> 0;
}

async function unpack(payload: Blob, method: number, size: number) {
  if (method === 0 && payload.size === size) return new Uint8Array(await payload.arrayBuffer());
  if (method !== 8)
    throw new ImportError("Unsupported ZIP compression. Choose the unzipped SPORT.csv.");
  const output = new Uint8Array(size);
  const reader = payload.stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > size) throw new ImportError("The ZIP size check failed.");
      output.set(value, length);
      length += value.length;
    }
  } finally {
    await reader.cancel();
  }
  if (length !== size) throw new ImportError("The ZIP is incomplete.");
  return output;
}

export async function readSportZip(file: Blob) {
  const size = Math.min(file.size, 65535 + 22);
  const tail = await bytes(file, file.size - size, size);
  const end = directoryEnd(tail);
  const count = tail.getUint16(end + 10, true);
  const length = tail.getUint32(end + 12, true);
  const start = tail.getUint32(end + 16, true);
  if (
    tail.getUint32(end + 4, true) ||
    count > 10000 ||
    length > 4 * 1024 * 1024 ||
    start + length !== file.size - size + end
  )
    throw new ImportError("Choose SPORT.csv directly for large, split or ZIP64 exports.");
  const dir = await bytes(file, start, length);
  const decoder = new TextDecoder();
  let at = 0;
  let match: number | undefined;
  for (let i = 0; i < count; i++) {
    if (dir.getUint32(at, true) !== 0x02014b50)
      throw new ImportError("The ZIP directory is damaged.");
    const nameSize = dir.getUint16(at + 28, true);
    const name = decoder.decode(new Uint8Array(dir.buffer, at + 46, nameSize));
    if (/(^|[\\/])SPORT(?:[_-]\d[\d_-]*)?\.csv$/i.test(name) && !name.startsWith("__MACOSX/")) {
      if (match !== undefined)
        throw new ImportError(
          "Multiple workout files found. Unzip and choose one SPORT.csv at a time.",
        );
      match = at;
    }
    at += 46 + nameSize + dir.getUint16(at + 30, true) + dir.getUint16(at + 32, true);
  }
  if (match === undefined)
    throw new ImportError("No SPORT.csv found. Choose a Zepp workout export.");
  const offset = dir.getUint32(match + 42, true);
  const local = await bytes(file, offset, 30);
  if (local.getUint32(0, true) !== 0x04034b50) throw new ImportError("Invalid ZIP entry.");
  if ((dir.getUint16(match + 8, true) | local.getUint16(6, true)) & 1)
    throw new ImportError(
      "This ZIP is encrypted. Unlock it on your computer, then select SPORT.csv.",
    );
  const compressed = dir.getUint32(match + 20, true);
  const expanded = dir.getUint32(match + 24, true);
  const from = offset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
  if (compressed > maxCsvBytes + 65536 || expanded > maxCsvBytes || from + compressed > start)
    throw new ImportError("Choose a valid SPORT.csv up to 8 MiB.");
  const data = await unpack(
    file.slice(from, from + compressed),
    dir.getUint16(match + 10, true),
    expanded,
  );
  if (checksum(data) !== dir.getUint32(match + 16, true))
    throw new ImportError("ZIP checksum failed. Try a fresh export.");
  return new TextDecoder("utf-8", { fatal: true }).decode(data);
}
