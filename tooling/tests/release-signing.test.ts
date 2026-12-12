import { describe, expect, test } from "bun:test";
import { repairMacOsSignature } from "../release-signing";

describe("repairMacOsSignature", () => {
  test("removes Bun's malformed signature before applying a valid ad-hoc signature", async () => {
    const calls: string[][] = [];

    await repairMacOsSignature("/fixture/zepplens-darwin-arm64", async (args) => {
      calls.push([...args]);
      return 0;
    });

    expect(calls).toEqual([
      ["/usr/bin/codesign", "--remove-signature", "/fixture/zepplens-darwin-arm64"],
      [
        "/usr/bin/codesign",
        "--force",
        "--sign",
        "-",
        "--timestamp=none",
        "/fixture/zepplens-darwin-arm64",
      ],
      ["/usr/bin/codesign", "--verify", "--verbose=4", "/fixture/zepplens-darwin-arm64"],
    ]);
  });

  test("fails instead of checksumming an unsigned artifact", async () => {
    await expect(
      repairMacOsSignature("/fixture/zepplens-darwin-arm64", async () => 1),
    ).rejects.toThrow("macOS release signing failed");
  });
});
