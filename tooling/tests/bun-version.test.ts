import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { bunVersionWarning, pinnedBunVersion } from "../bun-version";

const root = resolve(import.meta.dir, "..", "..");

describe("Bun version pin", () => {
  test("reads the pinned version from .bun-version", () => {
    expect(pinnedBunVersion(root)).toBe(readFileSync(resolve(root, ".bun-version"), "utf8").trim());
  });

  test("warns prominently, naming both versions, when the running Bun differs", () => {
    const warning = bunVersionWarning("1.4.0", "1.4.3");
    expect(warning).toContain("this build runs on Bun 1.4.3, but .bun-version pins Bun 1.4.0");
    expect(warning).toContain("embed the Bun 1.4.3 runtime");
    expect(warning?.split("\n")[0]).toMatch(/^!{78}$/);
  });

  test("stays silent on the pinned Bun", () => {
    expect(bunVersionWarning("1.4.0", "1.4.0")).toBeUndefined();
  });

  test("CI and release workflows install the pinned Bun from .bun-version", () => {
    for (const workflow of ["ci.yml", "release.yml"]) {
      const source = readFileSync(resolve(root, ".github", "workflows", workflow), "utf8");
      expect(source).not.toMatch(/bun-version:/);
      expect(source.match(/bun-version-file: \.bun-version/g)?.length).toBe(
        source.match(/oven-sh\/setup-bun@/g)?.length,
      );
    }
  });
});
