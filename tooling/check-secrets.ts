import { readdirSync, readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";

export interface SecretScanFile {
  path: string;
  source: string;
}

const assignmentPattern =
  /(?:access[_-]?token|auth[_-]?token|app[_-]?token|authorization|cookie)\s*["']?\s*[:=]\s*["']([^"'\s]{16,})["']/gi;
const bearerPattern = /authorization\s*:\s*bearer\s+([a-z0-9._~+/=-]{16,})/gi;
const privateKeyPattern = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const openAiKeyPattern = /\bsk-[a-z0-9]{20,}\b/i;

export function findSecretLikeContent(files: readonly SecretScanFile[]): string[] {
  const findings: string[] = [];
  for (const file of files) {
    if (hasUnsafeMatch(file.source, assignmentPattern)) {
      findings.push(`${file.path}: credential-shaped assignment`);
    }
    if (hasUnsafeMatch(file.source, bearerPattern)) {
      findings.push(`${file.path}: bearer credential`);
    }
    if (privateKeyPattern.test(file.source)) findings.push(`${file.path}: private key`);
    if (openAiKeyPattern.test(file.source)) findings.push(`${file.path}: API key`);
  }
  return findings.sort();
}

function hasUnsafeMatch(source: string, pattern: RegExp): boolean {
  pattern.lastIndex = 0;
  for (const match of source.matchAll(pattern)) {
    const candidate = match[1] ?? "";
    if (!/(?:example|fixture|must-not|redacted|test-only)/i.test(candidate)) return true;
  }
  return false;
}

function collectTextFiles(directory: string, root: string): SecretScanFile[] {
  const files: SecretScanFile[] = [];
  for (const entry of readdirSync(directory)) {
    if ([".git", "dist", "node_modules"].includes(entry)) continue;
    const absolute = resolve(directory, entry);
    if (statSync(absolute).isDirectory()) {
      files.push(...collectTextFiles(absolute, root));
      continue;
    }
    if (!/\.(?:css|html|[cm]?js|json|md|toml|ts|tsx|ya?ml)$/.test(entry)) continue;
    files.push({ path: relative(root, absolute), source: readFileSync(absolute, "utf8") });
  }
  return files;
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const findings = findSecretLikeContent(collectTextFiles(root, root));
  if (findings.length > 0) {
    console.error(`Possible checked-in secrets:\n${findings.join("\n")}`);
    process.exit(1);
  }
  console.log("Secret scan: pass");
}
