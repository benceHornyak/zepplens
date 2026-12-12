import type { Stats } from "node:fs";
import { stat } from "node:fs/promises";
import { CliError } from "./cli";

const maxHarBytes = 32 * 1_024 * 1_024;

export async function readHarFile(path: string, maxBytes = maxHarBytes): Promise<unknown> {
  let info: Stats;
  try {
    info = await stat(path);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw new CliError("HAR file does not exist");
    throw new CliError("HAR file could not be read");
  }
  if (!info.isFile()) throw new CliError("HAR path is not a file");
  if (info.size > maxBytes) throw new CliError("HAR file is too large");
  let source: string;
  try {
    source = await Bun.file(path).text();
  } catch {
    throw new CliError("HAR file could not be read");
  }
  try {
    return JSON.parse(source) as unknown;
  } catch {
    throw new CliError("HAR file is not valid JSON");
  }
}
