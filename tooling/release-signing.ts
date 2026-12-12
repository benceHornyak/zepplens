export type ReleaseCommandRunner = (args: readonly string[]) => Promise<number>;

export async function repairMacOsSignature(
  artifact: string,
  run: ReleaseCommandRunner = runReleaseCommand,
): Promise<void> {
  const commands = [
    ["/usr/bin/codesign", "--remove-signature", artifact],
    ["/usr/bin/codesign", "--force", "--sign", "-", "--timestamp=none", artifact],
    ["/usr/bin/codesign", "--verify", "--verbose=4", artifact],
  ] as const;
  for (const command of commands) {
    if ((await run(command)) !== 0) throw new Error("macOS release signing failed");
  }
}

async function runReleaseCommand(args: readonly string[]): Promise<number> {
  const child = Bun.spawn([...args], { stderr: "pipe", stdout: "ignore" });
  await new Response(child.stderr).arrayBuffer();
  return child.exited;
}
