import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export function pinnedBunVersion(root: string): string {
  return readFileSync(resolve(root, ".bun-version"), "utf8").trim();
}

/**
 * A prominent warning when the running Bun is not the pinned one, else undefined. A compiled
 * executable embeds the runtime of the Bun that built it, so such a build is not the CI build.
 */
export function bunVersionWarning(pinned: string, running: string): string | undefined {
  if (pinned === running) return undefined;
  const rule = "!".repeat(78);
  return [
    rule,
    `WARNING: this build runs on Bun ${running}, but .bun-version pins Bun ${pinned}.`,
    `The executables embed the Bun ${running} runtime and their notices name Bun ${running},`,
    "so they differ from the CI release build. Use the pinned Bun for release artifacts.",
    rule,
  ].join("\n");
}
