import { resolve } from "node:path";
import { cliBundleConfig, webBundleConfig } from "./bundle-config";

/** Builds both release bundles in memory and returns their metafile inputs, relative to cwd. */
export async function releaseBundleInputs(root: string): Promise<string[]> {
  const web = await Bun.build(webBundleConfig(root));
  if (!web.success) throw new AggregateError(web.logs, "Web bundle failed");
  const cli = await Bun.build(cliBundleConfig(root, "<html></html>"));
  if (!cli.success) throw new AggregateError(cli.logs, "CLI bundle failed");
  return [...Object.keys(web.metafile?.inputs ?? {}), ...Object.keys(cli.metafile?.inputs ?? {})];
}

// Run as a script by the notices test: under `bun test` on Linux, an in-process Bun.build cannot
// resolve the workspace's symlinked @zepplens packages, while a separate process can.
if (import.meta.main) {
  console.log(JSON.stringify(await releaseBundleInputs(resolve(import.meta.dir, ".."))));
}
