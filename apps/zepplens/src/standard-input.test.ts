import { describe, expect, test } from "bun:test";
import { closeSync, constants, openSync, writeSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStandardInput, waitForAbortOrInputEnd } from "./standard-input";

const echoScript = join(import.meta.dir, "fixtures", "standard-input-echo.ts");
const exitDeadlineMs = 3_000;

async function exitWithin(process: Bun.Subprocess, deadlineMs: number): Promise<number | null> {
  const timeout = new Promise<"timeout">((resolve) =>
    setTimeout(() => resolve("timeout"), deadlineMs),
  );
  const result = await Promise.race([process.exited, timeout]);
  if (result === "timeout") {
    process.kill("SIGKILL");
    await process.exited;
    return null;
  }
  return result;
}

async function readUntil(stream: ReadableStream<Uint8Array>, marker: string): Promise<string> {
  const reader = stream.getReader();
  let text = "";
  while (!text.includes(marker)) {
    const { done, value } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  return text;
}

async function makeFifo(): Promise<string> {
  const path = join(await mkdtemp(join(tmpdir(), "zepplens-stdin-")), "input.fifo");
  const made = Bun.spawnSync(["mkfifo", path]);
  expect(made.exitCode).toBe(0);
  return path;
}

/**
 * Spawns the echo script with a named FIFO on stdin and returns the open writer descriptor.
 * Both ends are opened here without ever blocking (a non-blocking placeholder reader lets the
 * writer open at once), and the child inherits the blocking read end. A child left to open the
 * FIFO itself can stall forever, and under emulated Linux the blocked spawn also deadlocks the
 * thread that would open the writer.
 */
function spawnWithFifo(fifo: string) {
  const placeholder = openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK);
  const writer = openSync(fifo, constants.O_WRONLY);
  const reader = openSync(fifo, constants.O_RDONLY);
  closeSync(placeholder);
  try {
    const child = Bun.spawn([process.execPath, echoScript], {
      stderr: "inherit",
      stdin: reader,
      stdout: "pipe",
    });
    return { child, writer };
  } finally {
    closeSync(reader);
  }
}

describe.skipIf(process.platform === "win32")("standard input end-of-file", () => {
  test("a named FIFO on stdin ends the wait once its writer closes", async () => {
    const { child, writer } = spawnWithFifo(await makeFifo());
    writeSync(writer, "first\n");
    writeSync(writer, "second\n");
    closeSync(writer);

    expect(await exitWithin(child, exitDeadlineMs)).toBe(0);
    const output = await new Response(child.stdout).text();
    expect(output.replaceAll("data:", "")).toBe("ready\nfirst\nsecond\nended\n");
  });

  test("a pipe on stdin ends the wait at end-of-file", async () => {
    const child = Bun.spawn([process.execPath, echoScript], {
      stderr: "inherit",
      stdin: "pipe",
      stdout: "pipe",
    });
    child.stdin.write("hello\n");
    await child.stdin.end();

    expect(await exitWithin(child, exitDeadlineMs)).toBe(0);
    expect(await new Response(child.stdout).text()).toBe("ready\ndata:hello\nended\n");
  });

  test("an abort ends the process while the FIFO writer is still open", async () => {
    const { child, writer } = spawnWithFifo(await makeFifo());
    try {
      expect(await readUntil(child.stdout, "ready\n")).toBe("ready\n");
      child.kill("SIGTERM");
      expect(await exitWithin(child, exitDeadlineMs)).toBe(0);
    } finally {
      closeSync(writer);
    }
  });

  test("an idle open pipe does not busy-poll and exits promptly after dispose", async () => {
    const modulePath = join(import.meta.dir, "standard-input.ts");
    const idleScript = [
      `import { openStandardInput, waitForAbortOrInputEnd } from ${JSON.stringify(modulePath)};`,
      "using input = openStandardInput();",
      "const controller = new AbortController();",
      "setTimeout(() => controller.abort(), 1_000).unref();",
      "const before = process.cpuUsage();",
      "await waitForAbortOrInputEnd(controller.signal, input.ended);",
      "const delta = process.cpuUsage(before);",
      "console.log(JSON.stringify((delta.user + delta.system) / 1_000));",
    ].join("\n");
    const child = Bun.spawn([process.execPath, "-e", idleScript], {
      stderr: "inherit",
      stdin: "pipe",
      stdout: "pipe",
    });

    expect(await exitWithin(child, exitDeadlineMs)).toBe(0);
    const cpuMs = Number((await new Response(child.stdout).text()).trim());
    expect(Number.isFinite(cpuMs)).toBe(true);
    expect(cpuMs).toBeLessThan(200);
  });
});

describe("waitForAbortOrInputEnd", () => {
  test("returns at once for an aborted signal and on input end", async () => {
    const controller = new AbortController();
    controller.abort();
    await waitForAbortOrInputEnd(controller.signal, new Promise(() => undefined));
    await waitForAbortOrInputEnd(new AbortController().signal, Promise.resolve());
  });

  test("dispose stops reading without waiting for input", () => {
    const input = openStandardInput();
    input[Symbol.dispose]();
    expect(input.stream.destroyed).toBe(true);
  });
});
