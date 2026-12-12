import { CliError } from "./cli";

interface EncryptedStoreOption {
  encrypted: boolean;
  loginArgs: string[];
}

export function parseEncryptedStoreOption(args: readonly string[]): EncryptedStoreOption {
  const encryptedFlags = args.filter((argument) => argument === "--encrypted-store").length;
  if (encryptedFlags > 1) {
    throw new CliError("--encrypted-store may be specified only once");
  }
  const loginArgs = args.filter((argument) => argument !== "--encrypted-store");
  if (encryptedFlags === 0) return { encrypted: false, loginArgs };

  const headlessHar = loginArgs.length === 2 && loginArgs[0] === "--har" && !!loginArgs[1];
  const storedCheck = loginArgs.length === 1 && loginArgs[0] === "--check";
  if (!headlessHar && !storedCheck) {
    throw new CliError("Encrypted storage is available only with --har or --check");
  }
  return { encrypted: true, loginArgs };
}

export async function readPipedPassphrase(
  stream: ReadableStream<Uint8Array>,
  interactive = false,
): Promise<string> {
  return readSingleLineFromStandardInput(stream, interactive, "Encrypted-store passphrase");
}

export async function readSingleLineFromStandardInput(
  stream: ReadableStream<Uint8Array>,
  interactive: boolean,
  label: string,
  maxBytes = 1_024,
): Promise<string> {
  if (interactive) {
    throw new CliError(`${label} must be piped through standard input`);
  }

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      byteLength += result.value.byteLength;
      if (byteLength > maxBytes) {
        throw new CliError(`${label} must not exceed ${maxBytes} bytes`);
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    let value: string;
    try {
      value = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new CliError(`${label} must be valid UTF-8`);
    }
    if (value.endsWith("\n")) value = value.slice(0, -1);
    if (value.endsWith("\r")) value = value.slice(0, -1);
    if (value.includes("\n") || value.includes("\r")) {
      throw new CliError(`${label} must contain exactly one line`);
    }
    return value;
  } finally {
    bytes.fill(0);
  }
}
