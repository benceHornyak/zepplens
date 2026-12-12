import { describe, expect, test } from "bun:test";
import { nativeReleaseTarget, releaseTargets } from "../release-targets";

describe("release targets", () => {
  test("names exactly the three supported standalone artifacts", () => {
    expect(releaseTargets).toEqual([
      {
        artifact: "zepplens-darwin-arm64",
        target: "bun-darwin-arm64",
      },
      {
        artifact: "zepplens-linux-x64",
        target: "bun-linux-x64-baseline",
      },
      {
        artifact: "zepplens-windows-x64.exe",
        target: "bun-windows-x64-baseline",
      },
    ]);
  });

  test("selects only supported native runner combinations", () => {
    expect(nativeReleaseTarget("darwin", "arm64")?.artifact).toBe("zepplens-darwin-arm64");
    expect(nativeReleaseTarget("linux", "x64")?.artifact).toBe("zepplens-linux-x64");
    expect(nativeReleaseTarget("win32", "x64")?.artifact).toBe("zepplens-windows-x64.exe");
    expect(nativeReleaseTarget("darwin", "x64")).toBeUndefined();
  });
});
