import { describe, expect, test } from "bun:test";
import { applicationDataPaths, authMetadataPath } from "./platform-paths";

describe("authMetadataPath", () => {
  test("uses platform-appropriate external application-data directories", () => {
    expect(authMetadataPath({ env: {}, homeDirectory: "/Users/alice", platform: "darwin" })).toBe(
      "/Users/alice/Library/Application Support/ZeppLens/auth.json",
    );

    expect(
      authMetadataPath({
        env: { XDG_DATA_HOME: "/data/alice" },
        homeDirectory: "/home/alice",
        platform: "linux",
      }),
    ).toBe("/data/alice/zepplens/auth.json");
    expect(authMetadataPath({ env: {}, homeDirectory: "/home/alice", platform: "linux" })).toBe(
      "/home/alice/.local/share/zepplens/auth.json",
    );

    expect(
      authMetadataPath({
        env: { LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local" },
        homeDirectory: "C:\\Users\\Alice",
        platform: "win32",
      }),
    ).toBe("C:\\Users\\Alice\\AppData\\Local\\ZeppLens\\auth.json");
  });

  test("fails instead of silently choosing an unsafe Windows fallback", () => {
    expect(() =>
      authMetadataPath({ env: {}, homeDirectory: "C:\\Users\\Alice", platform: "win32" }),
    ).toThrow("LOCALAPPDATA is unavailable");
  });
});

describe("applicationDataPaths", () => {
  test("keeps every writable artifact beneath one platform data directory", () => {
    expect(
      applicationDataPaths({
        env: {},
        homeDirectory: "/Users/alice",
        platform: "darwin",
      }),
    ).toEqual({
      authLock: "/Users/alice/Library/Application Support/ZeppLens/auth.lock",
      authMetadata: "/Users/alice/Library/Application Support/ZeppLens/auth.json",
      backupDirectory: "/Users/alice/Library/Application Support/ZeppLens/backups",
      database: "/Users/alice/Library/Application Support/ZeppLens/zepplens.sqlite3",
      databaseLock: "/Users/alice/Library/Application Support/ZeppLens/database.lock",
      exportDirectory: "/Users/alice/Library/Application Support/ZeppLens/exports",
      root: "/Users/alice/Library/Application Support/ZeppLens",
    });
  });
});
