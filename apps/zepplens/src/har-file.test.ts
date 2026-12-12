import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp } from "node:fs/promises";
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

  test("explains missing paths, directories, oversized and non-JSON files", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-har-"));
    await mkdir(join(directory, "folder.har"));
    await Bun.write(join(directory, "large.har"), "x".repeat(11));
    await Bun.write(join(directory, "invalid.har"), "not json");

    await expect(readHarFile(join(directory, "missing.har"))).rejects.toThrow(
      "HAR file does not exist",
    );
    await expect(readHarFile(join(directory, "missing", "nested.har"))).rejects.toThrow(
      "HAR file does not exist",
    );
    await expect(readHarFile(join(directory, "folder.har"))).rejects.toThrow(
      "HAR path is not a file",
    );
    await expect(readHarFile(join(directory, "large.har"), 10)).rejects.toThrow(
      "HAR file is too large",
    );
    await expect(readHarFile(join(directory, "invalid.har"))).rejects.toThrow(
      "HAR file is not valid JSON",
    );
  });
});
