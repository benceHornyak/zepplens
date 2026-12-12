import { readdirSync, readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";

const forbiddenPatterns = [
  /(^|\/)Cargo\.toml$/,
  /(^|\/)Cargo\.lock$/,
  /(^|\/)src-tauri(\/|$)/,
  /(^|\/)package-lock\.json$/,
  /(^|\/)pnpm-lock\.yaml$/,
  /(^|\/)yarn\.lock$/,
  /(^|\/)(vite|webpack)\.config\.[cm]?[jt]s$/,
];

const forbiddenContent = ["@tauri-apps/", "electron", "vite", "webpack"];

interface PolicyFile {
  path: string;
  source: string;
}

export function findForbiddenPaths(paths: readonly string[]): string[] {
  return paths.filter((path) => forbiddenPatterns.some((pattern) => pattern.test(path))).sort();
}

export function findForbiddenContent(files: readonly PolicyFile[]): string[] {
  const violations: string[] = [];
  for (const file of files) {
    for (const dependency of forbiddenContent) {
      if (file.source.includes(dependency)) {
        violations.push(`${file.path}: forbidden runtime or build dependency ${dependency}`);
      }
    }
  }
  return violations.sort();
}

function collectPaths(directory: string, root: string): string[] {
  const paths: string[] = [];
  for (const entry of readdirSync(directory)) {
    if (entry === ".git" || entry === "dist" || entry === "node_modules") continue;
    const absolute = resolve(directory, entry);
    const path = relative(root, absolute);
    paths.push(path);
    if (statSync(absolute).isDirectory()) paths.push(...collectPaths(absolute, root));
  }
  return paths;
}

function collectPolicyFiles(directory: string, root: string): PolicyFile[] {
  const files: PolicyFile[] = [];
  for (const entry of readdirSync(directory)) {
    if (entry === ".git" || entry === "dist" || entry === "node_modules") continue;
    const absolute = resolve(directory, entry);
    if (statSync(absolute).isDirectory()) {
      files.push(...collectPolicyFiles(absolute, root));
    } else if (entry === "package.json" || entry.endsWith(".ts") || entry.endsWith(".tsx")) {
      files.push({ path: relative(root, absolute), source: readFileSync(absolute, "utf8") });
    }
  }
  return files;
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const forbidden = findForbiddenPaths(collectPaths(root, root));
  const content = findForbiddenContent([
    { path: "package.json", source: readFileSync(resolve(root, "package.json"), "utf8") },
    ...collectPolicyFiles(resolve(root, "apps"), root),
    ...collectPolicyFiles(resolve(root, "packages"), root),
  ]);
  const violations = [...forbidden, ...content];
  if (violations.length > 0) {
    console.error(`Forbidden repository content:\n${violations.join("\n")}`);
    process.exit(1);
  }
  console.log("Repository policy: pass");
}
