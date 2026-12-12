import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { zepplensVersion } from "../packages/contracts/src/product";
import { nativeReleaseTarget } from "./release-targets";

const repository = "https://github.com/benceHornyak/zepplens";

export function releaseVersion(tag?: string) {
  if (
    !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(zepplensVersion) ||
    (tag !== undefined && tag !== `v${zepplensVersion}`)
  )
    throw new Error("Release tag must match the ZeppLens CLI version");
  return zepplensVersion;
}

async function archive(root: string, platform: "darwin" | "linux", arch: "arm64" | "x64") {
  const target = nativeReleaseTarget(platform, arch);
  if (!target) throw new Error("Missing Homebrew target");
  const release = resolve(root, "dist/release");
  const name = `${target.artifact}.tar.gz`;
  const path = resolve(release, name);
  const stage = await mkdtemp(resolve(tmpdir(), "zepplens-brew-"));
  try {
    await copyFile(resolve(release, target.artifact), resolve(stage, "zepplens"));
    await copyFile(resolve(root, "LICENSE"), resolve(stage, "LICENSE"));
    const resources = ["THIRD_PARTY_NOTICES.md", "RUNTIME.md", "zepplens.js"];
    for (const file of resources) {
      await copyFile(resolve(release, file), resolve(stage, file));
    }
    execFileSync("tar", ["-czf", path, "zepplens", "LICENSE", ...resources], {
      cwd: stage,
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    const sha = new Bun.CryptoHasher("sha256")
      .update(await Bun.file(path).arrayBuffer())
      .digest("hex");
    return { name, sha };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export async function packageHomebrew(root: string, tag?: string) {
  const version = releaseVersion(tag);
  const mac = await archive(root, "darwin", "arm64");
  const linux = await archive(root, "linux", "x64");
  const url = `${repository}/releases/download/v${version}`;
  const directory = resolve(root, "dist/homebrew-tap/Formula");
  await mkdir(directory, { recursive: true });
  await Bun.write(
    resolve(directory, "zepplens.rb"),
    `class Zepplens < Formula
  desc "Archive Zepp health data locally and explore it through a dashboard or MCP"
  homepage "${repository}"
  version "${version}"
  license "MIT"

  on_macos do
    url "${url}/${mac.name}"
    sha256 "${mac.sha}"
    depends_on arch: :arm64
  end

  on_linux do
    url "${url}/${linux.name}"
    sha256 "${linux.sha}"
    depends_on arch: :x86_64
  end

  def install
    bin.install "zepplens"
    doc.install "THIRD_PARTY_NOTICES.md", "RUNTIME.md"
    libexec.install "zepplens.js"
  end

  def caveats
    <<~EOS
      Run zepplens setup --open to connect your account.
      Keep your HAR private and delete it after verification.
    EOS
  end

  test do
    assert_equal "zepplens #{version}", shell_output("#{bin}/zepplens version").strip
  end
end
`,
  );
  return [mac, linux].map(({ sha, name }) => `${sha}  ${name}`);
}
