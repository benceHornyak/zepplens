import { cp, mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { webBundleConfig } from "./bundle-config";
import { inlineDashboard } from "./inline-assets";

import { bunRuntimeNotice, generateThirdPartyNotices } from "./third-party-notices";

const root = resolve(import.meta.dir, "..");
const outdir = resolve(root, "dist/demo");
const site = resolve(root, "dist/site");
await mkdir(site, { recursive: true });
await cp(resolve(root, "site"), site, { recursive: true });
const config = webBundleConfig(root);
const result = await Bun.build({
  ...config,
  define: { ...config.define, ZEPPLENS_DEMO: "true" },
  outdir,
});
if (!result.success) throw new AggregateError(result.logs, "Demo build failed");
if (!result.metafile) throw new Error("Missing demo bundle metadata");
const notices = generateThirdPartyNotices({
  bunRuntime: bunRuntimeNotice(root),
  cwd: process.cwd(),
  header: await readFile(resolve(root, "THIRD_PARTY_NOTICES.md"), "utf8"),
  inputs: Object.keys(result.metafile.inputs),
  vendoredLicenseDirectory: resolve(root, "tooling", "vendored-licenses"),
});
await Bun.write(resolve(site, "THIRD_PARTY_NOTICES.md"), notices);
const html = (await inlineDashboard(outdir))
  .replace(
    "<title>ZeppLens — Local health observatory</title>",
    "<title>ZeppLens · Interactive demo</title>",
  )
  .replace(
    "<head>",
    `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data: blob:; connect-src 'none'; base-uri 'none'">`,
  );
await Bun.write(resolve(site, "demo.html"), html);
console.log("Site and interactive demo built in dist/site");
