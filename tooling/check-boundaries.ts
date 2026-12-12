import { readdirSync, readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";

export interface SourceFile {
  path: string;
  source: string;
}

const importPattern = /(?:import|export)\s+(?:type\s+)?(?:[^"']*?\s+from\s+)?["']([^"']+)["']/g;

const forbiddenByLayer: Record<string, readonly string[]> = {
  application: [
    "@zepplens/infrastructure",
    "@zepplens/http",
    "@zepplens/mcp",
    "@modelcontextprotocol/",
    "@tanstack/",
    "bun:",
    "react",
  ],
  contracts: [
    "@zepplens/application",
    "@zepplens/infrastructure",
    "@zepplens/http",
    "@zepplens/mcp",
    "@modelcontextprotocol/",
    "@tanstack/",
    "bun:",
    "react",
  ],
  domain: ["@zepplens/", "@modelcontextprotocol/", "@tanstack/", "bun:", "react"],
  http: ["@zepplens/infrastructure", "@zepplens/mcp"],
  mcp: ["@zepplens/infrastructure", "@zepplens/http"],
};

function layerFor(path: string): string | undefined {
  return path.match(/^packages\/([^/]+)\//)?.[1];
}

export function findBoundaryViolations(files: readonly SourceFile[]): string[] {
  const violations: string[] = [];

  for (const file of files) {
    const layer = layerFor(file.path);
    if (!layer) continue;
    const testFile = /\.(?:spec|test)\.[jt]sx?$/.test(file.path);

    const forbidden = forbiddenByLayer[layer] ?? [];
    for (const match of file.source.matchAll(importPattern)) {
      const specifier = match[1];
      if (testFile && specifier === "bun:test") continue;
      if (specifier && forbidden.some((prefix) => specifier.startsWith(prefix))) {
        violations.push(`${file.path}: ${layer} cannot import ${specifier}`);
      }
    }
  }

  return violations.sort();
}

function collectTypeScriptFiles(directory: string, root: string): SourceFile[] {
  const files: SourceFile[] = [];
  for (const entry of readdirSync(directory)) {
    const absolute = resolve(directory, entry);
    if (statSync(absolute).isDirectory()) {
      files.push(...collectTypeScriptFiles(absolute, root));
    } else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) {
      files.push({
        path: relative(root, absolute),
        source: readFileSync(absolute, "utf8"),
      });
    }
  }
  return files;
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const violations = findBoundaryViolations(
    collectTypeScriptFiles(resolve(root, "packages"), root),
  );
  if (violations.length > 0) {
    console.error(violations.join("\n"));
    process.exit(1);
  }
  console.log("Dependency boundaries: pass");
}
