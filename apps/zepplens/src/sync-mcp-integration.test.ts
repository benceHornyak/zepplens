import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { SyncHealthData } from "@zepplens/application";
import {
  applyMigrations,
  bindArchiveAccount,
  SqliteHealthQuery,
  SqliteSyncRepository,
  ZeppBandDataSource,
} from "@zepplens/infrastructure";
import { createZeppLensMcpServer } from "@zepplens/mcp";

describe("sync to MCP integration", () => {
  test("keeps normalized metric and coverage vocabulary aligned through SQLite", async () => {
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    bindArchiveAccount(database, "123456");
    const source = new ZeppBandDataSource(
      {
        accountId: "123456",
        regionOrigin: "https://api-mifit-de2.zepp.com",
        token: "test-token",
      },
      {
        fetch: async (request) => {
          const url = new URL(request.url);
          return Response.json({
            data: calendarDates(
              url.searchParams.get("from_date") ?? "",
              url.searchParams.get("to_date") ?? "",
            ).map((date) => ({
              date_time: date,
              summary: JSON.stringify({
                slp: {
                  dp: 60,
                  lt: 120,
                  st: (Date.parse(`${date}T00:00:00.000Z`) - 3 * 60 * 60 * 1_000) / 1_000,
                },
                stp: { cal: 22, dis: 1_234, ttl: 2_345 },
              }),
            })),
          });
        },
        now: () => new Date("2026-01-30T12:00:00.000Z"),
        timeZone: "UTC",
      },
    );
    await new SyncHealthData(source, new SqliteSyncRepository(database), {
      createRunId: () => "integration-run",
      now: () => new Date("2026-01-30T12:00:00.000Z"),
    }).execute();

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createZeppLensMcpServer(new SqliteHealthQuery(database));
    const client = new Client({ name: "zepplens-integration", version: "1.0.0" });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const summary = await client.callTool({
        name: "daily_summary",
        arguments: { date: "2026-01-15", utcOffsetMinutes: 0 },
      });
      const coverage = await client.callTool({
        name: "data_coverage",
        arguments: {
          endAt: "2026-01-16T00:00:00.000Z",
          limit: 10,
          metricKey: "distance_meters",
          startAt: "2026-01-15T00:00:00.000Z",
        },
      });
      const sleepCoverage = await client.callTool({
        name: "data_coverage",
        arguments: {
          endAt: "2026-01-16T00:00:00.000Z",
          limit: 10,
          metricKey: "sleep_total_minutes",
          startAt: "2026-01-15T00:00:00.000Z",
        },
      });

      expect(summary.structuredContent).toMatchObject({
        metrics: {
          active_calories_kcal: [expect.objectContaining({ unit: "kcal" })],
          distance_meters: [expect.objectContaining({ unit: "m" })],
          sleep_total_minutes: [
            expect.objectContaining({
              observedAt: "2026-01-15T00:00:00.000Z",
              unit: "min",
            }),
          ],
          steps: [expect.objectContaining({ unit: "count" })],
        },
      });
      expect(coverage.structuredContent).toMatchObject({
        intervals: [
          expect.objectContaining({
            metricKey: "distance_meters",
            state: "fetched_present",
          }),
        ],
      });
      expect(sleepCoverage.structuredContent).toMatchObject({
        intervals: [
          expect.objectContaining({
            metricKey: "sleep_total_minutes",
            startAt: "2026-01-15T00:00:00.000Z",
            state: "fetched_present",
          }),
        ],
      });
    } finally {
      await client.close();
      await server.close();
    }
  });
});

function calendarDates(fromDate: string, toDate: string): string[] {
  const dates: string[] = [];
  for (
    let timestamp = Date.parse(`${fromDate}T00:00:00.000Z`);
    timestamp <= Date.parse(`${toDate}T00:00:00.000Z`);
    timestamp += 24 * 60 * 60 * 1_000
  ) {
    dates.push(new Date(timestamp).toISOString().slice(0, 10));
  }
  return dates;
}
