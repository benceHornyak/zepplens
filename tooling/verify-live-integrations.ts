// Explicit opt-in only: reads the account owner's local archive, never logs values.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { z } from "zod";
import {
  parseHealthStatus,
  parseMetricObservations,
  workoutPageSchema,
  workoutSchema,
} from "../packages/contracts/src";

if (process.env.ZEPPLENS_LIVE_VERIFY !== "1")
  throw new Error("Live verification requires explicit opt-in");
const executable = resolve("dist/release/zepplens-darwin-arm64");
const endAt = new Date().toISOString(),
  startAt = new Date(Date.now() - 30 * 86400000).toISOString();
const transport = new StdioClientTransport({
  command: executable,
  args: ["mcp"],
  env: { ...process.env, PATH: "/usr/bin:/bin" },
  stderr: "pipe",
});
let stderr = "";
transport.stderr?.on("data", (chunk) => {
  stderr += String(chunk);
});
const client = new Client({ name: "zepplens-live-verifier", version: "1.0.0" });
const directory = await mkdtemp(join(tmpdir(), "zepplens-live-verify-"));
try {
  await client.connect(transport);
  const tools = await client.listTools();
  const status = await client.callTool({ name: "health_status" });
  const hearts = await client.callTool({
    name: "metric_series",
    arguments: { metricKey: "heart_rate", startAt, endAt, limit: 20 },
  });
  const workouts = await client.callTool({
    name: "workout_list",
    arguments: { startAt, endAt, limit: 20 },
  });
  const recovery = await client.callTool({
    name: "recovery_metrics",
    arguments: { startAt, endAt, limit: 1000 },
  });
  if ([status, hearts, workouts, recovery].some((r) => r.isError))
    throw new Error("MCP query failed");
  const items = workoutPageSchema.parse(workouts.structuredContent).items;
  if (!Array.isArray(items)) throw new Error("Workout response is invalid");
  if (items[0]) {
    const detail = await client.callTool({
      name: "workout_detail",
      arguments: { workoutId: items[0].id },
    });
    if (
      detail.isError ||
      !z.object({ workout: workoutSchema.nullable() }).parse(detail.structuredContent).workout
    )
      throw new Error("Workout detail failed");
  }
  const path = join(directory, "health.json");
  const child = Bun.spawn(
    [
      executable,
      "export",
      "--from",
      startAt.slice(0, 10),
      "--to",
      endAt.slice(0, 10),
      "--format",
      "json",
      "--output",
      path,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if ((await child.exited) !== 0) throw new Error("Bounded export failed");
  const file = Bun.file(path);
  const exported = await file.json();
  if (!Array.isArray(exported.metrics) || (await file.stat()).mode % 512 !== 384)
    throw new Error("Export contract or permissions failed");
  const api = await fetch("http://127.0.0.1:43921/api/v1/status");
  const apiStatus = parseHealthStatus(await api.json());
  if (
    JSON.stringify(apiStatus.counts) !==
    JSON.stringify(parseHealthStatus(status.structuredContent).counts)
  )
    throw new Error("Dashboard and MCP counts differ");
  if (stderr) throw new Error("Unexpected MCP stderr");
  console.log(
    JSON.stringify({
      tools: tools.tools.length,
      counts: apiStatus.counts,
      heartSamples: parseMetricObservations(
        z.object({ observations: z.unknown() }).parse(hearts.structuredContent).observations,
      ).length,
      workouts: items.length,
      recoveryMetricKeys: Object.keys(
        z
          .object({ metrics: z.record(z.string(), z.array(z.unknown())) })
          .parse(recovery.structuredContent).metrics,
      ),
      exportedMetrics: exported.metrics.length,
      exportPermissions: "0600",
      mcpStderrEmpty: true,
    }),
  );
} finally {
  await client.close();
  await rm(directory, { recursive: true, force: true });
}
