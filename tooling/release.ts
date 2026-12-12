import { chmod, copyFile, mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { bunVersionWarning, pinnedBunVersion } from "./bun-version";
import { packageHomebrew } from "./homebrew";
import { repairMacOsSignature } from "./release-signing";
import { nativeReleaseTarget, releaseTargets } from "./release-targets";

const root = resolve(import.meta.dir, "..");
// A warning, not a failure, so a contributor can still build locally on another Bun.
const versionWarning = bunVersionWarning(pinnedBunVersion(root), Bun.version);
if (versionWarning) console.warn(versionWarning);

await import("./build");

const releaseDirectory = resolve(root, "dist", "release");
const entrypoint = resolve(root, "dist", "cli", "index.js");
await rm(releaseDirectory, { force: true, recursive: true });
await mkdir(releaseDirectory, { recursive: true });

const checksums: string[] = [];
// Include the exact input to the standalone compiler so it can also run under a modified runtime.
for (const [source, name] of [
  ["LICENSE", "LICENSE"],
  ["dist/THIRD_PARTY_NOTICES.md", "THIRD_PARTY_NOTICES.md"],
  ["docs/runtime.md", "RUNTIME.md"],
  [entrypoint, "zepplens.js"],
] as const) {
  const file = resolve(releaseDirectory, name);
  await copyFile(resolve(root, source), file);
  checksums.push(`${await sha256(file)}  ${name}`);
}
const selectedTargets = Bun.argv.includes("--native")
  ? [nativeReleaseTarget(process.platform, process.arch)]
  : [...releaseTargets];
if (selectedTargets.some((target) => !target)) {
  throw new Error(`Unsupported native release target: ${process.platform}/${process.arch}`);
}
for (const release of selectedTargets) {
  if (!release) continue;
  const outfile = resolve(releaseDirectory, release.artifact);
  const result = await Bun.build({
    compile: {
      autoloadBunfig: false,
      autoloadDotenv: false,
      outfile,
      target: release.target,
    },
    entrypoints: [entrypoint],
    minify: true,
  });
  if (!result.success) {
    throw new AggregateError(result.logs, `Release build failed for ${release.target}`);
  }
  if (!release.artifact.endsWith(".exe")) await chmod(outfile, 0o755);
  if (release.target === "bun-darwin-arm64") {
    if (process.platform !== "darwin") {
      throw new Error("The macOS release artifact must be built and signed on macOS");
    }
    await repairMacOsSignature(outfile);
  }
  checksums.push(`${await sha256(outfile)}  ${release.artifact}`);
}

if (!Bun.argv.includes("--native")) {
  const tag = process.env.GITHUB_REF_TYPE === "tag" ? process.env.GITHUB_REF_NAME : undefined;
  checksums.push(...(await packageHomebrew(root, tag)));
}

await Bun.write(resolve(releaseDirectory, "SHA256SUMS"), `${checksums.join("\n")}\n`);
console.log(`Release builds: pass (${selectedTargets.length} targets)`);
// Repeated last so the warning is not lost above the build output.
if (versionWarning) console.warn(versionWarning);

async function sha256(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);
  return hasher.digest("hex");
}
