import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { cliBundleConfig, webBundleConfig } from "./bundle-config";
import { inlineAssets } from "./inline-assets";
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
await Bun.write(
  resolve(output, "THIRD_PARTY_NOTICES.md"),
  `${notices}\n${(await Promise.all(fonts)).join("\n")}`,
);

console.log("Production build: pass");

async function inlineDashboard(directory: string): Promise<string> {
  const indexPath = resolve(directory, "index.html");
  const html = await Bun.file(indexPath).text();
  const stylesheet = html.match(/<link[^>]+href="\.\/(.+?\.css)"[^>]*>/);
  const script = html.match(/<script[^>]+src="\.\/(.+?\.js)"[^>]*><\/script>/);
  if (!stylesheet?.[1] || !script?.[1]) throw new Error("Web build assets could not be inlined");
  const css = await Bun.file(resolve(directory, stylesheet[1])).text();
  const javascript = await Bun.file(resolve(directory, script[1])).text();
  return inlineAssets(html, stylesheet[0], script[0], css, javascript);
}
