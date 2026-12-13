import type { Stats } from "node:fs";
import { stat } from "node:fs/promises";
import { CliError } from "./cli";

const maxHarBytes = 32 * 1_024 * 1_024;
const exportAgain =
  "Export it again from the Network tab of the signed-in Zepp tab (Export HAR or Save All As HAR) and pass that file unchanged.";

export async function readHarFile(path: string, maxBytes = maxHarBytes): Promise<unknown> {
  let info: Stats;
  try {
    info = await stat(path);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT" || code === "ENOTDIR")
      throw new CliError(`HAR file does not exist: ${path}. Check the path and try again.`);
    throw new CliError(`HAR file could not be read: ${path}. Check its file permissions.`);
  }
  if (!info.isFile()) throw new CliError(`HAR path is not a file: ${path}`);
  if (info.size === 0) throw new CliError(`HAR file is empty: ${path}. ${exportAgain}`);
  if (info.size > maxBytes)
    throw new CliError(
      `HAR file is too large (${formatSize(info.size)}; the limit is ${formatSize(maxBytes)}): ${path}. ` +
        "Record a shorter session: close other tabs, open the Network tab on the signed-in Zepp page, reload it and export again.",
    );
  let source: string;
  try {
    source = await Bun.file(path).text();
  } catch {
    throw new CliError(`HAR file could not be read: ${path}. Check its file permissions.`);
  }
  try {
    return JSON.parse(source) as unknown;
  } catch {
    throw new CliError(`HAR file is not valid JSON: ${path}. ${exportAgain}`);
  }
}

function formatSize(bytes: number): string {
  const mebibytes = bytes / 1_048_576;
  if (mebibytes >= 1)
    return `${Number.isInteger(mebibytes) ? mebibytes : mebibytes.toFixed(1)} MiB`;
  return `${bytes} bytes`;
}
