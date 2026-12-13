import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { zepplensVersion } from "../../packages/contracts/src/product";
import { packageHomebrew, releaseVersion } from "../homebrew";

test("release tags must match the installed CLI", () => {
  expect(releaseVersion(`v${zepplensVersion}`)).toBe(zepplensVersion);
  expect(() => releaseVersion("vwrong")).toThrow("Release tag");
});

test.skipIf(process.platform === "win32")(
  "tap pins both packaged downloads to their SHA-256 checksums",
  async () => {
    const root = await mkdtemp(resolve(tmpdir(), "zepplens-tap-test-"));
    try {
      const dir = resolve(root, "dist/release");
      await mkdir(dir, { recursive: true });
      await Bun.write(resolve(root, "LICENSE"), "test license");
      const resources = ["THIRD_PARTY_NOTICES.md", "RUNTIME.md", "zepplens.js"];
      for (const file of resources) await Bun.write(resolve(dir, file), file);
      const names = ["zepplens-darwin-arm64", "zepplens-linux-x64"];
      for (const name of names) await Bun.write(resolve(dir, name), name);
      const checksums = await packageHomebrew(root);
      const formula = await Bun.file(resolve(root, "dist/homebrew-tap/Formula/zepplens.rb")).text();
      for (const name of names) {
        const file = `${name}.tar.gz`;
        const contents = execFileSync("tar", ["-tzf", resolve(dir, file)], { encoding: "utf8" })
          .trim()
          .split("\n");
        expect(contents).toEqual(["zepplens", "LICENSE", ...resources]);
        const digest = createHash("sha256")
          .update(await Bun.file(resolve(dir, file)).bytes())
          .digest("hex");
        expect(checksums).toContain(`${digest}  ${file}`);
        expect(formula).toContain(
          `/releases/download/v${zepplensVersion}/${file}"\n    sha256 "${digest}"`,
        );
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
