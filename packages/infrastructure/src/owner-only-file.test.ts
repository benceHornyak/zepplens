import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeOwnerOnlyExclusive } from "./owner-only-file";

describe("writeOwnerOnlyExclusive", () => {
  test("writes a new owner-only file without leaving temporary files", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-owner-only-"));
    const path = join(directory, "export.json");

    await writeOwnerOnlyExclusive(path, "new");

    expect(await readFile(path, "utf8")).toBe("new");
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await readdir(directory)).toEqual(["export.json"]);
  });

  test("refuses an existing path with EEXIST and leaves it untouched", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-owner-only-"));
    const path = join(directory, "export.json");
    await Bun.write(path, "original");

    const error = await writeOwnerOnlyExclusive(path, "replacement").catch(
      (caught: unknown) => caught,
    );

    expect((error as { code?: unknown }).code).toBe("EEXIST");
    expect(await readFile(path, "utf8")).toBe("original");
    expect(await readdir(directory)).toEqual(["export.json"]);
  });
});
