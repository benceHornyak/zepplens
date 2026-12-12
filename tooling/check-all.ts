const commands = [
  ["bun", "run", "format:check"],
  ["bun", "run", "typecheck"],
  ["bun", "run", "test"],
  ["bun", "run", "check:boundaries"],
  ["bun", "run", "check:repository"],
  ["bun", "run", "check:secrets"],
] as const;

for (const command of commands) {
  const child = Bun.spawn([...command], { stderr: "inherit", stdout: "inherit" });
  const exitCode = await child.exited;
  if (exitCode !== 0) process.exit(exitCode);
}
