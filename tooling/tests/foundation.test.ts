import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../..");

const requiredPaths = [
  ".bun-version",
  "package.json",
  "tsconfig.json",
  "apps/web/package.json",
  "apps/zepplens/package.json",
  "packages/domain/package.json",
  "packages/application/package.json",
  "packages/infrastructure/package.json",
  "packages/http/package.json",
  "packages/mcp/package.json",
  "packages/contracts/package.json",
  "tooling/check-boundaries.ts",
  "tooling/check-repository.ts",
  ".github/workflows/ci.yml",
];

describe("checkpoint 0 foundation", () => {
  test("contains the required Bun workspace skeleton", () => {
    const missing = requiredPaths.filter((path) => !existsSync(join(root, path)));
    expect(missing).toEqual([]);
  });

  test("pins Bun 1.4.3", () => {
    expect(readFileSync(join(root, ".bun-version"), "utf8").trim()).toBe("1.4.3");
  });

  test("verifies the native credential store on every CI target", () => {
    const workflow = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");

    expect(workflow).toContain("bun run verify:secrets");
    expect(workflow).toContain("dbus-run-session");
    expect(workflow).toContain("gnome-keyring-daemon");
  });
});
