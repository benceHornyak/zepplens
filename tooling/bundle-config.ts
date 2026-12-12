import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Shared by build.ts and the notices test so the notices cover exactly what the release bundles.
export function webBundleConfig(root: string) {
  return {
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    entrypoints: [resolve(root, "apps/web/index.html")],
    metafile: true,
    minify: true,
    target: "browser",
  } satisfies Bun.BuildConfig;
}

export function cliBundleConfig(root: string, dashboardHtml: string) {
  return {
    define: {
      SETUP_FONTS: JSON.stringify(
        ["dm-sans", "instrument-serif"]
          .map(
            (name, index) =>
              `@font-face{font-family:${index ? "Display" : "DM"};font-style:${index ? "italic" : "normal"};font-weight:${index ? "400" : "100 900"};src:url(data:font/woff2;base64,${readFileSync(resolve(root, "site/fonts", `${name}.woff2`)).toString("base64")})}`,
          )
          .join(""),
      ),
      DASHBOARD_HTML_BASE64: JSON.stringify(Buffer.from(dashboardHtml).toString("base64")),
    },
    entrypoints: [resolve(root, "apps/zepplens/src/index.ts")],
    metafile: true,
    minify: true,
    target: "bun",
  } satisfies Bun.BuildConfig;
}
