import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const projects = [
  "packages/domain",
  "packages/contracts",
  "packages/application",
  "packages/infrastructure",
  "packages/http",
  "packages/mcp",
  "apps/zepplens",
  "apps/web",
  "tooling",
];

for (const project of projects) {
  const child = Bun.spawn(
    ["bun", "x", "tsc", "--noEmit", "--pretty", "false", "--project", resolve(root, project)],
    { stderr: "inherit", stdout: "inherit" },
  );
  const exitCode = await child.exited;
  if (exitCode !== 0) process.exit(exitCode);
}

console.log("Type check: pass");
