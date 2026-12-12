import { spawn } from "node:child_process";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/client";
import { zepplensVersion } from "../packages/contracts/src/product";

export const expectedVersionOutput = `zepplens ${zepplensVersion}`;

export const mcpToolNames = [
  "daily_summary",
  "data_coverage",
  "health_status",
  "metric_series",
  "recovery_metrics",
  "sleep_detail",
  "sleep_sessions",
  "workout_detail",
  "workout_list",
] as const;

export interface McpSmokeClient {
  callTool(request: { arguments: Record<string, unknown>; name: string }): Promise<unknown>;
  listTools(): Promise<{ tools: readonly { name: string }[] }>;
}

interface SmokeCall {
  arguments: Record<string, unknown>;
  /** Returns a failure description, or undefined when the structured result is acceptable. */
  check(result: Record<string, unknown>): string | undefined;
  name: (typeof mcpToolNames)[number];
}

const dayMilliseconds = 24 * 60 * 60 * 1_000;

/** Lists the nine tools and calls each with minimal valid arguments against an empty archive. */
export async function smokeEmptyArchiveMcp(
  client: McpSmokeClient,
  now = new Date(),
): Promise<number> {
  const names = (await client.listTools()).tools.map(({ name }) => name).sort();
  if (names.join(",") !== mcpToolNames.join(",")) {
    throw new Error(`MCP tool list mismatch: ${names.join(", ")}`);
  }
  for (const call of emptyArchiveCalls(now)) {
    const result = await client.callTool({ arguments: call.arguments, name: call.name });
    const problem = structuredProblem(result) ?? call.check(structuredContent(result));
    if (problem) throw new Error(`MCP ${call.name} smoke failed: ${problem}`);
  }
  return names.length;
}

export interface StdioServerCommand {
  args: readonly string[];
  command: string;
  env: Record<string, string>;
}

/** How long a stdio server may take to exit after its standard input ends. */
export const inputEndExitMilliseconds = 1_500;

/**
 * Starts the stdio MCP server, waits for its initialize response, then ends its standard input
 * and requires it to exit 0 by itself within the limit, without stderr output. MCP clients
 * signal shutdown only by closing stdin; the SDK transport's close() would otherwise hide a
 * server that ignores EOF by killing it after a grace period. Returns the exit delay in ms.
 */
export async function smokeMcpExitsOnInputEnd(
  server: StdioServerCommand,
  { exitMilliseconds = inputEndExitMilliseconds, startMilliseconds = 10_000 } = {},
): Promise<number> {
  const child = spawn(server.command, [...server.args], {
    env: server.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  // "close" fires after the process exited and its output streams ended, so stderr is complete.
  const closed = new Promise<string>((resolveClose, rejectClose) => {
    child.once("error", rejectClose);
    child.once("close", (code, signal) => resolveClose(signal ?? String(code)));
  });
  // The stdin pipe can report EPIPE if the server exits early; the exit status explains why.
  child.stdin.on("error", () => {});
  try {
    const initialized = firstJsonLine(child.stdout);
    child.stdin.write(
      `${JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "initialize",
        params: {
          capabilities: {},
          clientInfo: { name: "zepplens-native-release-smoke", version: "1.0.0" },
          protocolVersion: LATEST_PROTOCOL_VERSION,
        },
      })}\n`,
    );
    const response = await withDeadline(
      Promise.race([
        initialized,
        closed.then((status) => {
          throw new Error(`MCP server exited (${status}) before answering initialize`);
        }),
      ]),
      startMilliseconds,
      "MCP server did not answer initialize",
    );
    if (!isRecord(response) || response.id !== 1 || !isRecord(response.result)) {
      throw new Error("MCP server did not return an initialize result");
    }
    const started = performance.now();
    child.stdin.end();
    const status = await withDeadline(
      closed,
      exitMilliseconds,
      `MCP server did not exit within ${exitMilliseconds} ms after its standard input ended`,
    );
    const elapsed = Math.round(performance.now() - started);
    if (status !== "0") {
      throw new Error(`MCP server exited with ${status} after its standard input ended`);
    }
    if (stderr) throw new Error("MCP server wrote to stderr while shutting down");
    return elapsed;
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await closed.catch(() => undefined);
    }
  }
}

function firstJsonLine(stream: NodeJS.ReadableStream): Promise<unknown> {
  return new Promise((resolveLine, rejectLine) => {
    let buffered: string | undefined = "";
    // Later output is still drained so a full pipe can never block the server's exit.
    stream.on("data", (chunk: Buffer | string) => {
      if (buffered === undefined) return;
      buffered += chunk.toString();
      const newline = buffered.indexOf("\n");
      if (newline === -1) return;
      const line = buffered.slice(0, newline);
      buffered = undefined;
      try {
        resolveLine(JSON.parse(line));
      } catch {
        rejectLine(new Error("MCP server wrote a non-JSON line to stdout"));
      }
    });
  });
}

async function withDeadline<T>(promise: Promise<T>, milliseconds: number, message: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, rejectDeadline) => {
    timer = setTimeout(() => rejectDeadline(new Error(message)), milliseconds);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

function emptyArchiveCalls(now: Date): SmokeCall[] {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const endAt = new Date(today + dayMilliseconds).toISOString();
  const startAt = new Date(today - 6 * dayMilliseconds).toISOString();
  const date = new Date(today).toISOString().slice(0, 10);
  const startDate = startAt.slice(0, 10);
  const range = { endAt, startAt };
  const calendarDay = { date, utcOffsetMinutes: 0 };
  return [
    {
      arguments: {},
      check: (result) =>
        JSON.stringify(result) ===
        JSON.stringify({ counts: { coverage: 0, metrics: 0, rawRecords: 0 }, lastSync: null })
          ? undefined
          : `expected empty counts and no sync, got ${JSON.stringify(result)}`,
      name: "health_status",
    },
    {
      arguments: { ...range, metricKey: "steps" },
      check: (result) => observationsProblem(result.observations),
      name: "metric_series",
    },
    {
      arguments: calendarDay,
      check: (result) =>
        result.date === date ? metricMapProblem(result.metrics) : "date was not echoed",
      name: "daily_summary",
    },
    {
      arguments: { endDate: date, startDate, utcOffsetMinutes: 0 },
      check: (result) => {
        const sessions = result.sessions;
        if (!Array.isArray(sessions) || sessions.length !== 7) return "expected seven sessions";
        if (!isRecord(sessions[0]) || sessions[0].date !== startDate) return "wrong first date";
        for (const session of sessions) {
          const problem = isRecord(session) ? metricMapProblem(session.metrics) : "not an object";
          if (problem) return problem;
        }
        return undefined;
      },
      name: "sleep_sessions",
    },
    {
      arguments: calendarDay,
      check: (result) =>
        result.date === date ? metricMapProblem(result.metrics) : "date was not echoed",
      name: "sleep_detail",
    },
    {
      arguments: range,
      check: (result) =>
        Array.isArray(result.items) &&
        result.items.length === 0 &&
        result.nextOffset === null &&
        result.state === "not_fetched"
          ? undefined
          : `expected an empty not_fetched page, got ${JSON.stringify(result)}`,
      name: "workout_list",
    },
    {
      arguments: { workoutId: "0".repeat(64) },
      check: (result) => (result.workout === null ? undefined : "expected a null workout"),
      name: "workout_detail",
    },
    {
      arguments: range,
      check: (result) => metricMapProblem(result.metrics),
      name: "recovery_metrics",
    },
    {
      arguments: range,
      check: (result) =>
        Array.isArray(result.intervals) && result.intervals.length === 0
          ? undefined
          : "expected no coverage intervals",
      name: "data_coverage",
    },
  ];
}

function structuredProblem(result: unknown): string | undefined {
  if (!isRecord(result)) return "result is not an object";
  if (result.isError === true) {
    const content = Array.isArray(result.content) ? result.content : [];
    const text = content
      .map((item) => (isRecord(item) && typeof item.text === "string" ? item.text : ""))
      .join(" ")
      .trim();
    return text ? `tool returned an error (${text})` : "tool returned an error";
  }
  return isRecord(result.structuredContent) ? undefined : "structured content is missing";
}

function structuredContent(result: unknown): Record<string, unknown> {
  return isRecord(result) && isRecord(result.structuredContent) ? result.structuredContent : {};
}

// An empty archive may report missing values, but never an observed one.
function observationsProblem(observations: unknown): string | undefined {
  if (!Array.isArray(observations)) return "observations are not an array";
  return observations.some(
    (observation) =>
      !isRecord(observation) ||
      !isRecord(observation.value) ||
      observation.value.state !== "missing",
  )
    ? "an empty archive returned an observed value"
    : undefined;
}

function metricMapProblem(metrics: unknown): string | undefined {
  if (!isRecord(metrics) || Object.keys(metrics).length === 0) return "metrics map is empty";
  for (const observations of Object.values(metrics)) {
    const problem = observationsProblem(observations);
    if (problem) return problem;
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
