import { afterEach, describe, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  bunRuntimeNotice,
  generateThirdPartyNotices,
  type NoticesOptions,
} from "../third-party-notices";

const root = resolve(import.meta.dir, "..", "..");
const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function fixture(): { cwd: string; options: Omit<NoticesOptions, "inputs"> } {
  const cwd = mkdtempSync(join(tmpdir(), "zepplens-notices-"));
  temporaryDirectories.push(cwd);
  const store = join(cwd, "node_modules", ".bun");
  write(
    join(store, "alpha@1.0.0/node_modules/alpha/package.json"),
    JSON.stringify({ license: "MIT", name: "alpha", version: "1.0.0" }),
  );
  write(join(store, "alpha@1.0.0/node_modules/alpha/LICENSE"), "Alpha license text\r\n");
  write(join(store, "alpha@1.0.0/node_modules/alpha/index.js"), "export const alpha = 1;");
  write(
    join(store, "alpha@1.0.0/node_modules/alpha/sub/package.json"),
    JSON.stringify({ type: "module" }),
  );
  write(join(store, "alpha@1.0.0/node_modules/alpha/sub/index.js"), "export {};");
  const beta = join(store, "@scope+beta@2.0.0/node_modules/@scope/beta");
  write(
    join(beta, "package.json"),
    JSON.stringify({ license: "Apache-2.0", name: "@scope/beta", version: "2.0.0" }),
  );
  write(join(beta, "LICENSE.md"), "Beta ```fenced``` license");
  write(join(beta, "NOTICE"), "Beta notice");
  write(join(beta, "dist/index.mjs"), "export const beta = 2;");
  write(
    join(beta, "dist/index.mjs.map"),
    JSON.stringify({
      sources: [
        "../src/index.ts",
        "../../../node_modules/.pnpm/gamma@1.2.3_peer@4.0.0/node_modules/gamma/index.js",
        "../../../node_modules/.pnpm/gamma@1.2.3_peer@4.0.0/node_modules/gamma/lib/util.js",
      ],
      version: 3,
    }),
  );
  write(join(cwd, "apps/app/src/index.ts"), "export {};");
  const vendored = join(cwd, "vendored");
  write(join(vendored, "gamma@1.2.3.LICENSE"), "Gamma license text\n");
  write(
    join(vendored, "licenses.json"),
    JSON.stringify({ "delta@0.1.0": "MIT", "gamma@1.2.3": "BSD-3-Clause" }),
  );
  write(join(vendored, "delta@0.1.0.LICENSE"), "Delta license text\n");
  write(join(vendored, "unmapped.json"), JSON.stringify({ "alpha@1.0.0": "reviewed" }));
  return {
    cwd,
    options: {
      bunRuntime: {
        licenseDocument: "---\ntitle: License\n---\n\nBun itself is MIT-licensed.\n\n## Linked\n",
        source: "bun-types@9.9.9 docs/project/license.mdx",
        statementVersion: "9.9.9",
        version: "9.9.9",
      },
      cwd,
      header: "# Third-party notices\n\n## ZeppBridge\n\nZeppBridge MIT notice\n",
      vendoredLicenseDirectory: vendored,
    },
  };
}

describe("generateThirdPartyNotices", () => {
  test("lists each bundled package once with its license files, vendored code and Bun", () => {
    const { options } = fixture();
    const notices = generateThirdPartyNotices({
      ...options,
      inputs: [
        "apps/app/src/index.ts",
        "node_modules/.bun/alpha@1.0.0/node_modules/alpha/index.js",
        "node_modules/.bun/alpha@1.0.0/node_modules/alpha/sub/index.js",
        "node_modules/.bun/@scope+beta@2.0.0/node_modules/@scope/beta/dist/index.mjs",
      ],
    });

    expect(
      notices.startsWith("# Third-party notices\n\n## ZeppBridge\n\nZeppBridge MIT notice\n"),
    ).toBe(true);
    expect(notices.match(/^### alpha 1\.0\.0$/gm)).toHaveLength(1);
    expect(notices).toContain("Alpha license text\n");
    expect(notices).not.toContain("\r");
    expect(notices).toContain("### @scope/beta 2.0.0\n\nLicense: Apache-2.0");
    expect(notices).toContain("````text\nBeta ```fenced``` license\n````");
    expect(notices).toContain("Beta notice");
    expect(notices).toContain(
      "### gamma 1.2.3\n\nLicense: BSD-3-Clause. Vendored inside @scope/beta 2.0.0.",
    );
    expect(notices).toContain("Gamma license text");
    expect(notices).toContain("## Bun runtime 9.9.9");
    expect(notices).toContain(
      "embeds the Bun 9.9.9 runtime. The licensing statement below is reproduced from bun-types@9.9.9 docs/project/license.mdx.",
    );
    expect(notices).toContain("a versioned collection of upstream notices");
    expect(notices).toContain("Bun itself is MIT-licensed.");
    expect(notices).toContain("\n### Linked\n");
    expect(notices).not.toContain("title: License");
    expect(notices).not.toContain("apps/app");
    expect(notices.indexOf("### @scope/beta")).toBeLessThan(notices.indexOf("### alpha"));
    expect(notices.endsWith("\n")).toBe(true);
  });

  test("names the embedded Bun and says when the statement documents another release", () => {
    const { options } = fixture();
    const notices = generateThirdPartyNotices({
      ...options,
      bunRuntime: {
        ...options.bunRuntime,
        source: "bun-types@9.9.0 docs/project/license.mdx",
        statementVersion: "9.9.0",
        version: "9.9.3",
      },
      inputs: [],
    });
    expect(notices).toContain("## Bun runtime 9.9.3");
    expect(notices).toContain(
      "embeds the Bun 9.9.3 runtime. The licensing statement below is reproduced from bun-types@9.9.0 docs/project/license.mdx, which documents Bun 9.9.0, not the embedded Bun 9.9.3.",
    );
  });

  test("is deterministic regardless of bundler input order", () => {
    const { options } = fixture();
    const inputs = [
      "node_modules/.bun/alpha@1.0.0/node_modules/alpha/index.js",
      "node_modules/.bun/@scope+beta@2.0.0/node_modules/@scope/beta/dist/index.mjs",
    ];
    expect(generateThirdPartyNotices({ ...options, inputs })).toBe(
      generateThirdPartyNotices({ ...options, inputs: [...inputs].reverse() }),
    );
  });

  test("fails closed when a bundled package ships no license file", () => {
    const { cwd, options } = fixture();
    rmSync(join(cwd, "node_modules/.bun/alpha@1.0.0/node_modules/alpha/LICENSE"));
    expect(() =>
      generateThirdPartyNotices({
        ...options,
        inputs: ["node_modules/.bun/alpha@1.0.0/node_modules/alpha/index.js"],
      }),
    ).toThrow("Bundled package alpha@1.0.0 has no license file");
  });

  test("fails closed when vendored code has no checked-in license text", () => {
    const { cwd, options } = fixture();
    rmSync(join(cwd, "vendored/gamma@1.2.3.LICENSE"));
    expect(() =>
      generateThirdPartyNotices({
        ...options,
        inputs: ["node_modules/.bun/@scope+beta@2.0.0/node_modules/@scope/beta/dist/index.mjs"],
      }),
    ).toThrow("gamma@1.2.3 is vendored inside @scope/beta@2.0.0 but has no checked-in license");
  });
});

describe("vendored-code detection", () => {
  const beta = "node_modules/.bun/@scope+beta@2.0.0/node_modules/@scope/beta";
  const deltaSource = "../../../node_modules/.bun/delta@0.1.0/node_modules/delta/index.js";

  test("fails closed when a bundled file has no source map and its package was not reviewed", () => {
    const { cwd, options } = fixture();
    write(join(cwd, "vendored/unmapped.json"), JSON.stringify({ "alpha@0.9.0": "older review" }));
    expect(() =>
      generateThirdPartyNotices({
        ...options,
        inputs: ["node_modules/.bun/alpha@1.0.0/node_modules/alpha/sub/index.js"],
      }),
    ).toThrow(
      "Bundled file sub/index.js of alpha@1.0.0 has no source map, so code vendored inside it cannot be detected",
    );
  });

  test("reads an inline base64 source map", () => {
    const { cwd, options } = fixture();
    const map = Buffer.from(JSON.stringify({ sources: [deltaSource], version: 3 })).toString(
      "base64",
    );
    write(
      join(cwd, beta, "dist/inline.mjs"),
      `export {};\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,${map}\n`,
    );
    const notices = generateThirdPartyNotices({
      ...options,
      inputs: [`${beta}/dist/inline.mjs`],
    });
    expect(notices).toContain(
      "### delta 0.1.0\n\nLicense: MIT. Vendored inside @scope/beta 2.0.0.",
    );
  });

  test("follows a sourceMappingURL comment to a differently named map file", () => {
    const { cwd, options } = fixture();
    write(join(cwd, beta, "dist/named.mjs"), "export {};\n//# sourceMappingURL=maps/named.json\n");
    write(
      join(cwd, beta, "dist/maps/named.json"),
      JSON.stringify({ sources: [deltaSource], version: 3 }),
    );
    const notices = generateThirdPartyNotices({ ...options, inputs: [`${beta}/dist/named.mjs`] });
    expect(notices).toContain("### delta 0.1.0");
  });

  test("fails closed when a sourceMappingURL names a missing map file", () => {
    const { cwd, options } = fixture();
    write(join(cwd, beta, "dist/lost.mjs"), "export {};\n//# sourceMappingURL=lost.mjs.map\n");
    expect(() =>
      generateThirdPartyNotices({ ...options, inputs: [`${beta}/dist/lost.mjs`] }),
    ).toThrow("Bundled file dist/lost.mjs of @scope/beta@2.0.0 has no source map");
  });
});

describe("release notices for the real bundle", () => {
  test("cover every npm package the CLI and dashboard bundles contain", () => {
    // In-memory bundles with the exact release configuration; nothing is written to dist. They
    // are built in a child process (see bundle-inputs.ts).
    const child = Bun.spawnSync([process.execPath, resolve(root, "tooling", "bundle-inputs.ts")], {
      cwd: root,
      stderr: "pipe",
      stdout: "pipe",
    });
    expect(child.stderr.toString()).toBe("");
    expect(child.exitCode).toBe(0);
    const inputs = JSON.parse(child.stdout.toString()) as string[];
    const notices = generateThirdPartyNotices({
      bunRuntime: bunRuntimeNotice(root),
      cwd: root,
      header: readFileSync(resolve(root, "THIRD_PARTY_NOTICES.md"), "utf8"),
      inputs,
      vendoredLicenseDirectory: resolve(root, "tooling", "vendored-licenses"),
    });

    for (const name of [
      "@modelcontextprotocol/core",
      "@modelcontextprotocol/server",
      "@tanstack/query-core",
      "@tanstack/react-query",
      "react",
      "react-dom",
      "scheduler",
      "zod",
      "ajv",
      "ajv-formats",
      "content-type",
      "fast-deep-equal",
      "fast-uri",
      "json-schema-traverse",
    ]) {
      expect(notices).toMatch(new RegExp(`^### ${name.replace("/", "\\/")} \\d`, "m"));
    }
    expect(notices).toContain("## ZeppBridge");
    expect(notices).toContain(`## Bun runtime ${Bun.version}`);
    expect(notices).toContain(`embeds the Bun ${Bun.version} runtime.`);
    expect(notices).toContain("JavaScriptCore");
    expect(notices).not.toMatch(/^### @zepplens\//m);
  }, 30_000);
});

test("the pinned runtime has offline notices for linked libraries and named polyfills", () => {
  const runtime = bunRuntimeNotice(root);
  const notices = readFileSync(
    resolve(root, "tooling/runtime-licenses", `bun-${runtime.statementVersion}.txt`),
    "utf8",
  );
  expect(notices).toContain("GNU LIBRARY GENERAL PUBLIC LICENSE");
  expect(notices).toContain("GNU LESSER GENERAL PUBLIC LICENSE");
  const polyfills = runtime.licenseDocument.split("## Polyfills")[1]?.split("## ")[0] ?? "";
  const names = [...polyfills.matchAll(/\[`([\w-]+)`\]/g)];
  expect(names.length).toBeGreaterThan(0);
  for (const [, name] of names) expect(notices).toContain(`### npm-${name}\n`);
});
