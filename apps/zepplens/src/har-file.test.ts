import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readHarFile } from "./har-file";

describe("readHarFile", () => {
  test("parses a bounded JSON HAR file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-har-"));
    const path = join(directory, "export.har");
    await Bun.write(path, '{"log":{"entries":[]}}');

    expect(await readHarFile(path)).toEqual({ log: { entries: [] } });
  });

  test("explains missing paths, directories, empty, oversized and non-JSON files", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-har-"));
    await mkdir(join(directory, "folder.har"));
    await Bun.write(join(directory, "large.har"), "x".repeat(11));
    await Bun.write(join(directory, "invalid.har"), "not json");
    await Bun.write(join(directory, "empty.har"), "");
    const missing = join(directory, "missing.har");

    await expect(readHarFile(missing)).rejects.toThrow(`HAR file does not exist: ${missing}`);
    await expect(readHarFile(join(directory, "missing", "nested.har"))).rejects.toThrow(
      "HAR file does not exist",
    );
    await expect(readHarFile(join(directory, "folder.har"))).rejects.toThrow(
      "HAR path is not a file",
    );
    await expect(readHarFile(join(directory, "empty.har"))).rejects.toThrow(
      /HAR file is empty: .*Export it again from the Network tab/,
    );
    await expect(readHarFile(join(directory, "large.har"), 10)).rejects.toThrow(
      "HAR file is too large (11 bytes; the limit is 10 bytes)",
    );
    await expect(readHarFile(join(directory, "invalid.har"))).rejects.toThrow(
      /HAR file is not valid JSON: .*Export it again/,
    );
  });

  test("states the default 32 MiB limit", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-har-"));
    const path = join(directory, "huge.har");
    try {
      await Bun.write(path, new Uint8Array(32 * 1_048_576 + 1));
      await expect(readHarFile(path)).rejects.toThrow("the limit is 32 MiB");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
