import { describe, expect, test } from "bun:test";
import { findForbiddenContent, findForbiddenPaths } from "../check-repository";

describe("repository policy checker", () => {
  test("accepts the Bun-only source tree", () => {
    expect(findForbiddenPaths(["bun.lock", "apps/web/src/main.tsx"])).toEqual([]);
  });

  test("rejects alternative lockfiles and desktop-shell toolchains", () => {
    expect(
      findForbiddenPaths(["package-lock.json", "src-tauri/Cargo.toml", "apps/web/vite.config.ts"]),
    ).toEqual(["apps/web/vite.config.ts", "package-lock.json", "src-tauri/Cargo.toml"]);
  });

  test("rejects forbidden dependencies and production imports", () => {
    expect(
      findForbiddenContent([
        { path: "package.json", source: '{"dependencies":{"electron":"latest"}}' },
        { path: "apps/web/src/main.ts", source: 'import { invoke } from "@tauri-apps/api";' },
      ]),
    ).toEqual([
      "apps/web/src/main.ts: forbidden runtime or build dependency @tauri-apps/",
      "package.json: forbidden runtime or build dependency electron",
    ]);
  });
});
