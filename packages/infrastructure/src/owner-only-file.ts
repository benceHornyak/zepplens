import { type FileHandle, link, open, unlink } from "node:fs/promises";

export async function withAtomicOwnerOnlyFile<Result>(
  path: string,
  operation: (handle: FileHandle) => Promise<Result>,
): Promise<Result> {
  const temporaryPath = `${path}.${crypto.randomUUID()}.tmp`;
  const handle = await open(temporaryPath, "wx", 0o600);
  let result: Result;
  try {
    result = await operation(handle);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
  await handle.close();
  try {
    await link(temporaryPath, path);
  } finally {
    await unlink(temporaryPath).catch(() => undefined);
  }
  return result;
}

export async function writeOwnerOnlyExclusive(
  path: string,
  data: Uint8Array | string,
): Promise<void> {
  await withAtomicOwnerOnlyFile(path, async (handle) => {
    await handle.writeFile(data);
  });
}
