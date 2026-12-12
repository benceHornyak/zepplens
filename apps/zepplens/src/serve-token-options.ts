import { CliError } from "./cli";
import { readSingleLineFromStandardInput } from "./encrypted-store-options";

const minimumApiTokenBytes = 32;
const maximumApiTokenBytes = 1_024;

export async function readPipedApiToken(
  stream: ReadableStream<Uint8Array>,
  interactive = false,
): Promise<string> {
  const token = await readSingleLineFromStandardInput(stream, interactive, "Dashboard API token");
  if (!token.trim()) {
    throw new CliError("Dashboard API token must not be empty");
  }
  const encoded = new TextEncoder().encode(token);
  const byteLength = encoded.byteLength;
  encoded.fill(0);
  if (byteLength < minimumApiTokenBytes) {
    throw new CliError("Dashboard API token must be at least 32 UTF-8 bytes");
  }
  if (byteLength > maximumApiTokenBytes) {
    throw new CliError("Dashboard API token must not exceed 1024 bytes");
  }
  return token;
}
