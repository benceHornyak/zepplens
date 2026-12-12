import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { pinnedBunVersion } from "./bun-version";
import { cliBundleConfig, webBundleConfig } from "./bundle-config";
import { inlineDashboard } from "./inline-assets";
import { bunRuntimeNotice, generateThirdPartyNotices } from "./third-party-notices";

const root = resolve(import.meta.dir, "..");
const output = resolve(root, "dist");
await rm(output, { force: true, recursive: true });

const web = await Bun.build({ ...webBundleConfig(root), outdir: resolve(output, "web") });
if (!web.success) throw new AggregateError(web.logs, "Web build failed");
const dashboardHtml = await inlineDashboard(resolve(output, "web"));

const cli = await Bun.build({
  ...cliBundleConfig(root, dashboardHtml),
  outdir: resolve(output, "cli"),
});
if (!cli.success) throw new AggregateError(cli.logs, "CLI build failed");

if (!web.metafile || !cli.metafile)
  throw new Error("Bundle metadata for third-party notices is missing");
const notices = generateThirdPartyNotices({
  bunRuntime: bunRuntimeNotice(root),
  cwd: process.cwd(),
  header: await readFile(resolve(root, "THIRD_PARTY_NOTICES.md"), "utf8"),
  inputs: [...Object.keys(web.metafile.inputs), ...Object.keys(cli.metafile.inputs)],
  vendoredLicenseDirectory: resolve(root, "tooling", "vendored-licenses"),
});
const fonts = ["DM Sans", "Instrument Serif"].map((name) => {
  const file = name.toLowerCase().replaceAll(" ", "");
  return readFile(resolve(root, `site/fonts/${file}-OFL.txt`), "utf8").then(
    (license) => `## ${name}\n\n${license}`,
  );
});
const version = pinnedBunVersion(root);
const runtime = await readFile(
  resolve(root, `tooling/runtime-licenses/bun-${version}.txt`),
  "utf8",
);
await Bun.write(
  resolve(output, "THIRD_PARTY_NOTICES.md"),
  `${notices}\n${(await Promise.all(fonts)).join("\n")}\n## Additional notices for Bun ${version}\n\n${runtime}`,
);

console.log("Production build: pass");
