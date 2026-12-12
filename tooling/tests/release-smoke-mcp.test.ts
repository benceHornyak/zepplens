import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { runCli } from "../../apps/zepplens/src/cli";
import { applyMigrations } from "../../packages/infrastructure/src/database/migrations";
import { SqliteHealthQuery } from "../../packages/infrastructure/src/database/sqlite-health-query";
import { createZeppLensMcpServer } from "../../packages/mcp/src/server";
import {
  expectedVersionOutput,
  mcpToolNames,
  smokeEmptyArchiveMcp,
  smokeMcpExitsOnInputEnd,
} from "../release-smoke-mcp";

async function connect(database: Database): Promise<Client> {
  const server = createZeppLensMcpServer(new SqliteHealthQuery(database));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "release-smoke-test", version: "1.0.0" });
  await client.connect(clientTransport);
  return client;
}

describe("native release smoke MCP plan", () => {
  test("calls all nine tools against an empty archive and accepts their structured results", async () => {
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    const client = await connect(database);
    const called: string[] = [];
    const recording = {
      callTool: (request: { arguments: Record<string, unknown>; name: string }) => {
        called.push(request.name);
        return client.callTool(request);
      },
      listTools: () => client.listTools(),
    };
    try {
      expect(await smokeEmptyArchiveMcp(recording, new Date("2026-10-19T12:00:00.000Z"))).toBe(9);
    } finally {
      await client.close();
    }
    expect([...called].sort()).toEqual([...mcpToolNames]);
  });

  test("fails when the archive is not empty", async () => {
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    database.run(
      `INSERT INTO metric_points (metric_key, observed_at, state, value_real, unit)
       VALUES ('steps', '2026-10-19T00:00:00.000Z', 'observed', 10, 'count')`,
    );
    const client = await connect(database);
    try {
      await expect(
        smokeEmptyArchiveMcp(client, new Date("2026-10-19T12:00:00.000Z")),
      ).rejects.toThrow("MCP health_status smoke failed");
    } finally {
      await client.close();
    }
  });

  test("fails when a tool returns an error result", async () => {
    const failing = {
      callTool: async () => ({ content: [], isError: true }),
      listTools: async () => ({ tools: mcpToolNames.map((name) => ({ name })) }),
    };
    await expect(smokeEmptyArchiveMcp(failing)).rejects.toThrow(
      "MCP health_status smoke failed: tool returned an error",
    );
  });

  test("fails when the tool list differs from the documented nine tools", async () => {
    const missing = {
      callTool: async () => ({}),
      listTools: async () => ({ tools: mcpToolNames.slice(1).map((name) => ({ name })) }),
    };
    await expect(smokeEmptyArchiveMcp(missing)).rejects.toThrow("MCP tool list mismatch");
  });

  test("expects the version line the CLI prints from the contracts version", async () => {
    let stdout = "";
    const dependencies = {
      execute: async () => {},
      login: async () => {},
      stderr: () => {},
      stdout: (message: string) => {
        stdout += message;
      },
    };
    expect(await runCli(["version"], dependencies)).toBe(0);
    expect(stdout).toBe(expectedVersionOutput);
  });
});

// A stand-in stdio server: answers the first request, then runs `onEnd` when stdin ends.
function fakeServer(onEnd: string, onStart = "") {
  const source = `${onStart}
let answered = false;
process.stdin.on("data", () => {
  if (answered) return;
  answered = true;
  process.stdout.write(JSON.stringify({ id: 1, jsonrpc: "2.0", result: {} }) + "\\n");
});
process.stdin.on("end", () => { ${onEnd} });`;
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  return { args: ["-e", source], command: process.execPath, env };
}

describe("native release smoke stdin shutdown", () => {
  // Generous limits for passing cases: CI runners and emulated Linux start Bun slowly.
  const slow = { exitMilliseconds: 10_000, startMilliseconds: 20_000 };

  test("accepts a server that exits 0 by itself when its input ends", async () => {
    expect(await smokeMcpExitsOnInputEnd(fakeServer("process.exit(0);"), slow)).toBeLessThan(
      10_000,
    );
  }, 30_000);

  test("fails when the server keeps running after its input ends", async () => {
    await expect(
      smokeMcpExitsOnInputEnd(fakeServer("setInterval(() => {}, 1_000);"), {
        exitMilliseconds: 300,
        startMilliseconds: 20_000,
      }),
    ).rejects.toThrow("MCP server did not exit within 300 ms after its standard input ended");
  }, 30_000);

  test("fails when the server exits non-zero after its input ends", async () => {
    await expect(smokeMcpExitsOnInputEnd(fakeServer("process.exit(3);"), slow)).rejects.toThrow(
      "MCP server exited with 3 after its standard input ended",
    );
  }, 30_000);

  test("fails when the server writes to stderr while shutting down", async () => {
    await expect(
      smokeMcpExitsOnInputEnd(
        fakeServer('process.stderr.write("failed"); process.exitCode = 0;'),
        slow,
      ),
    ).rejects.toThrow("MCP server wrote to stderr while shutting down");
  }, 30_000);

  test("fails when the server exits before answering initialize", async () => {
    await expect(smokeMcpExitsOnInputEnd(fakeServer("", "process.exit(0);"), slow)).rejects.toThrow(
      "MCP server exited (0) before answering initialize",
    );
  }, 30_000);
});
