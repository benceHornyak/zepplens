import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import {
  expectedVersionOutput,
  smokeEmptyArchiveMcp,
  smokeMcpExitsOnInputEnd,
} from "./release-smoke-mcp";
import { nativeReleaseTarget } from "./release-targets";

const release = nativeReleaseTarget(process.platform, process.arch);
if (!release)
  throw new Error(`Unsupported native smoke runner: ${process.platform}/${process.arch}`);

const executable = resolve(import.meta.dir, "..", "dist", "release", release.artifact);
if (!(await Bun.file(executable).exists())) {
  throw new Error(`Native release artifact is missing: ${release.artifact}`);
}

const isolatedHome = await mkdtemp(join(tmpdir(), "zepplens-native-smoke-"));
const environment = isolatedEnvironment(isolatedHome);
try {
  const version = await run(["version"]);
  if (version.stdout.trim() !== expectedVersionOutput) {
    throw new Error(
      `Version smoke failed: expected ${expectedVersionOutput}, received ${version.stdout.length} characters`,
    );
  }

  const help = await run(["help"]);
  if (!help.stdout.includes("zepplens serve") || !help.stdout.includes("zepplens mcp")) {
    throw new Error("Help smoke failed");
  }

  const backup = await run(["backup", "--json"]);
  const backupResult = JSON.parse(backup.stdout) as { recordCounts?: Record<string, number> };
  if (backupResult.recordCounts?.archive_identity !== 0) throw new Error("Backup smoke failed");

  const status = await run(["status", "--json"]);
  const statusResult = JSON.parse(status.stdout) as { counts?: { rawRecords?: number } };
  if (statusResult.counts?.rawRecords !== 0) throw new Error("Status smoke failed");

  const dashboardPort = await smokeDashboard();
  const toolCount = await smokeMcp();
  const mcpExitDelay = await smokeMcpExitsOnInputEnd({
    args: ["mcp"],
    command: executable,
    env: environment,
  });
  console.log(
    `Native release smoke: pass (${release.artifact}, dashboard port ${dashboardPort}, ${toolCount} MCP tools called, MCP exited ${mcpExitDelay} ms after stdin ended)`,
  );
} finally {
  await rm(isolatedHome, { force: true, recursive: true });
}

async function run(args: readonly string[]): Promise<{ stderr: string; stdout: string }> {
  const child = Bun.spawnSync([executable, ...args], {
    env: environment,
    stderr: "pipe",
    stdout: "pipe",
    timeout: 15_000,
  });
  const stdout = child.stdout.toString();
  const stderr = child.stderr.toString();
  if (child.exitCode !== 0 || stderr) {
    throw new Error(`Native command failed (${args[0] ?? "unknown"}, exit ${child.exitCode})`);
  }
  return { stderr, stdout };
}

async function smokeDashboard(): Promise<number> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const randomPortOffset = crypto.getRandomValues(new Uint16Array(1)).at(0) ?? 0;
    const port = 49_152 + (randomPortOffset % 16_383);
    const child = Bun.spawn([executable, "serve", "--port", String(port)], {
      env: environment,
      stderr: "pipe",
      stdout: "pipe",
    });
    try {
      const statusResponse = await waitForDashboard(port, child);
      const status = (await statusResponse.json()) as { counts?: { metrics?: number } };
      if (status.counts?.metrics !== 0) throw new Error("Dashboard API smoke failed");
      if (statusResponse.headers.get("x-zepplens-api-version") !== "1") {
        throw new Error("Dashboard API version header is missing");
      }
      const page = await fetch(`http://127.0.0.1:${port}/metrics`);
      const html = await page.text();
      if ((html.match(/<\/script\s*>/gi) ?? []).length !== 1) {
        throw new Error("Embedded dashboard contains broken script boundaries");
      }
      if (
        !page.ok ||
        !page.headers.get("content-type")?.startsWith("text/html") ||
        !html.includes('id="root"')
      ) {
        throw new Error("Embedded dashboard smoke failed");
      }
      return port;
    } catch (error) {
      if ((await Promise.race([child.exited, delay(0).then(() => undefined)])) !== undefined) {
        if (attempt < 9) continue;
      }
      throw error;
    } finally {
      child.kill();
      await child.exited;
    }
  }
  throw new Error("Dashboard could not bind a native smoke port");
}

async function waitForDashboard(port: number, child: Bun.Subprocess): Promise<Response> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error("Dashboard process exited before readiness");
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/status`);
      if (response.ok) return response;
    } catch {
      // The native process has not bound yet.
    }
    await delay(50);
  }
  throw new Error("Dashboard readiness timed out");
}

async function smokeMcp(): Promise<number> {
  const transport = new StdioClientTransport({
    args: ["mcp"],
    command: executable,
    env: environment,
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  const client = new Client({ name: "zepplens-native-release-smoke", version: "1.0.0" });
  let toolCount: number;
  try {
    await client.connect(transport);
    toolCount = await smokeEmptyArchiveMcp(client);
  } finally {
    await client.close();
  }
  if (stderr) throw new Error("MCP wrote to stderr during the smoke test");
  return toolCount;
}

function isolatedEnvironment(home: string): Record<string, string> {
  const path =
    process.platform === "win32"
      ? join(process.env.SystemRoot ?? "C:\\Windows", "System32")
      : "/usr/bin:/bin";
  const environment: Record<string, string> = {
    HOME: home,
    LOCALAPPDATA: join(home, "AppData", "Local"),
    PATH: path,
    TEMP: home,
    TMP: home,
    TMPDIR: home,
    USERPROFILE: home,
  };
  if (process.platform === "win32") {
    environment.SystemRoot = process.env.SystemRoot ?? "C:\\Windows";
    environment.WINDIR = process.env.WINDIR ?? environment.SystemRoot;
  }
  return environment;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}
