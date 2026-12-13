import { describe, expect, test } from "bun:test";
import { closeSync, constants, openSync, writeSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applicationDataPaths,
  createDatabaseSnapshot,
  openWritableDatabase,
} from "@zepplens/infrastructure";

const entry = join(import.meta.dir, "index.ts");

async function isolatedHome() {
  const home = await mkdtemp(join(tmpdir(), "zepplens-lifecycle-"));
  const env = { ...process.env, HOME: home, XDG_DATA_HOME: join(home, ".local", "share") };
  const paths = applicationDataPaths({ env, homeDirectory: home, platform: process.platform });
  const opened = await openWritableDatabase(paths.database, paths.backupDirectory);
  const snapshot = await createDatabaseSnapshot(opened.database, paths.backupDirectory);
  opened.database.close();
  return { env, snapshot: snapshot.databasePath };
}

function run(args: string[], env: Record<string, string | undefined>) {
  return Bun.spawnSync([process.execPath, entry, ...args], { env, stdin: "ignore" });
}

/**
 * Starts `zepplens mcp` with a named FIFO on stdin and completes the MCP handshake.
 * Both ends are opened here without ever blocking (a non-blocking placeholder reader lets the
 * writer open at once), and the child inherits the blocking read end. A child left to open the
 * FIFO itself can stall forever, and under emulated Linux the blocked spawn also deadlocks the
 * thread that would open the writer.
 */
async function startMcpOnFifo(env: Record<string, string | undefined>) {
  const fifo = join(env.HOME ?? "", "mcp-input.fifo");
  expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
  const placeholder = openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK);
  const writer = openSync(fifo, constants.O_WRONLY);
  const reader = openSync(fifo, constants.O_RDONLY);
  closeSync(placeholder);
  let mcp: Bun.Subprocess<number, "pipe", "pipe">;
  try {
    mcp = Bun.spawn([process.execPath, entry, "mcp"], {
      env,
      stderr: "pipe",
      stdin: reader,
      stdout: "pipe",
    });
  } finally {
    closeSync(reader);
  }
  writeSync(
    writer,
    `${JSON.stringify({
      id: 1,
      jsonrpc: "2.0",
      method: "initialize",
      params: {
        capabilities: {},
        clientInfo: { name: "lifecycle-test", version: "1.0.0" },
        protocolVersion: "2025-06-18",
      },
    })}\n`,
  );
  const stdout = mcp.stdout.getReader();
  const { value } = await stdout.read();
  stdout.releaseLock();
  expect(new TextDecoder().decode(value)).toContain('"id":1');
  return { mcp, writer };
}

async function exitWithin(process: Bun.Subprocess, deadlineMs: number) {
  const exited = await Promise.race([
    process.exited,
    Bun.sleep(deadlineMs).then(() => "timeout" as const),
  ]);
  if (exited === "timeout") {
    process.kill("SIGKILL");
    await process.exited;
  }
  return exited;
}

describe.skipIf(process.platform === "win32")("zepplens mcp archive lifecycle", () => {
  test("mcp keeps restore out while serving and exits when its FIFO writer closes", async () => {
    const { env, snapshot } = await isolatedHome();
    const { mcp, writer } = await startMcpOnFifo(env);

    const refused = run(["restore", snapshot, "--json"], env);
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr.toString()).toContain(
      "Stop zepplens serve and zepplens mcp before restoring",
    );
    expect(run(["backup", "--json"], env).exitCode).toBe(0);

    closeSync(writer);
    expect(await exitWithin(mcp, 3_000)).toBe(0);

    const restored = run(["restore", snapshot, "--json"], env);
    expect(restored.stderr.toString()).toBe("");
    expect(restored.exitCode).toBe(0);
  });

  test("mcp starts before the first sync and answers tools with the setup hint", async () => {
    const home = await mkdtemp(join(tmpdir(), "zepplens-lifecycle-"));
    const env = { ...process.env, HOME: home, XDG_DATA_HOME: join(home, ".local", "share") };
    const { mcp, writer } = await startMcpOnFifo(env);
    try {
      writeSync(
        writer,
        `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
      );
      writeSync(
        writer,
        `${JSON.stringify({
          id: 2,
          jsonrpc: "2.0",
          method: "tools/call",
          params: { arguments: {}, name: "health_status" },
        })}\n`,
      );
      const stdout = mcp.stdout.getReader();
      let output = "";
      while (!output.includes('"id":2')) {
        const { done, value } = await stdout.read();
        if (done) break;
        output += new TextDecoder().decode(value);
      }
      stdout.releaseLock();
      expect(output).toContain('"isError":true');
      expect(output).toContain("zepplens setup --open");
    } finally {
      closeSync(writer);
    }
    expect(await exitWithin(mcp, 3_000)).toBe(0);
    expect(await new Response(mcp.stderr).text()).toBe("");
  });

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    test(`mcp exits cleanly on ${signal} while its FIFO writer is still open`, async () => {
      const { env, snapshot } = await isolatedHome();
      const { mcp, writer } = await startMcpOnFifo(env);
      try {
        mcp.kill(signal);
        expect(await exitWithin(mcp, 3_000)).toBe(0);
        expect(await new Response(mcp.stderr).text()).toBe("");
        // The reader registration was released, so restore is allowed again.
        expect(run(["restore", snapshot, "--json"], env).exitCode).toBe(0);
      } finally {
        closeSync(writer);
      }
    });
  }
});
