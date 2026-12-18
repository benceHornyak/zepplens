import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import type {
  CoverageEvidence,
  HealthCoverageReadModel,
  HealthReadModel,
  MetricObservation,
} from "@zepplens/application";
import { coverageMetricKeys, dailyMetricKeys, healthMetricKeys } from "@zepplens/contracts";
import { createZeppLensMcpServer, noArchiveMessage, type ZeppLensArchiveResolver } from "./server";

type ReadModel = HealthReadModel & HealthCoverageReadModel;

// SQLite's default BINARY collation, which `localeCompare` does not match for mixed-case text.
const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

// Mirrors SqliteHealthQuery: half-open ranges, overlap for coverage, ascending order (observed_at,
// then unit), hard limit.
function archive(points: MetricObservation[], intervals: CoverageEvidence[]): ReadModel {
  return {
    workouts: () => ({
      fetchedUntil: "2026-09-04T00:00:00.000Z",
      items: [],
      nextOffset: null,
      state: "fetched_empty",
    }),
    workout: () => null,
    coverage: (input) =>
      intervals
        .filter(
          (interval) =>
            interval.endAt > input.startAt &&
            interval.startAt < input.endAt &&
            (input.metricKey === undefined || interval.metricKey === input.metricKey),
        )
        .sort(
          (left, right) =>
            left.startAt.localeCompare(right.startAt) ||
            left.metricKey.localeCompare(right.metricKey),
        )
        .slice(0, input.limit),
    metricSeries: (input) =>
      points
        .filter(
          (point) =>
            point.metricKey === input.metricKey &&
            point.observedAt >= input.startAt &&
            point.observedAt < input.endAt,
        )
        .sort(
          (left, right) =>
            compareText(left.observedAt, right.observedAt) || compareText(left.unit, right.unit),
        )
        .slice(0, input.limit),
    status: () => ({
      counts: { coverage: 4, metrics: 8, rawRecords: 2 },
      lastSync: {
        completedAt: "2026-09-01T10:01:00.000Z",
        startedAt: "2026-09-01T10:00:00.000Z",
        status: "succeeded",
      },
    }),
  };
}

// A sync-timezone calendar day as the band source writes it: one point per key at local
// midnight, one coverage interval per daily key spanning that local day.
function syncDay(
  timeZone: string,
  startAt: string,
  endAt: string,
  values: Partial<Record<(typeof dailyMetricKeys)[number], number>> | null,
): { intervals: CoverageEvidence[]; points: MetricObservation[] } {
  const points: MetricObservation[] = Object.entries(values ?? {}).map(([metricKey, value]) => ({
    metricKey,
    observedAt: startAt,
    unit: metricKey === "steps" ? "count" : "min",
    value: { state: "observed", value },
  }));
  const intervals = dailyMetricKeys.map((metricKey) => ({
    endAt,
    metricKey,
    sourceScope: `daily:${timeZone}`,
    startAt,
    state:
      values && metricKey in values ? ("fetched_present" as const) : ("fetched_empty" as const),
  }));
  return { intervals, points };
}

function combine(...days: Array<{ intervals: CoverageEvidence[]; points: MetricObservation[] }>) {
  return archive(
    days.flatMap((day) => day.points),
    days.flatMap((day) => day.intervals),
  );
}

const sleepValues = (total: number, steps = 0) => ({
  sleep_awake_minutes: 10,
  sleep_deep_minutes: 60,
  sleep_light_minutes: total - 60,
  sleep_total_minutes: total,
  steps,
});

// America/New_York: EDT (-240) until 2026-11-01 02:00 local, then EST (-300).
const newYork = combine(
  syncDay(
    "America/New_York",
    "2026-08-31T04:00:00.000Z",
    "2026-09-01T04:00:00.000Z",
    sleepValues(400, 0),
  ),
  syncDay(
    "America/New_York",
    "2026-09-01T04:00:00.000Z",
    "2026-09-02T04:00:00.000Z",
    sleepValues(420, 1_000),
  ),
  syncDay("America/New_York", "2026-09-02T04:00:00.000Z", "2026-09-03T04:00:00.000Z", null),
  syncDay(
    "America/New_York",
    "2026-10-31T04:00:00.000Z",
    "2026-11-01T04:00:00.000Z",
    sleepValues(431),
  ),
  syncDay(
    "America/New_York",
    "2026-11-01T04:00:00.000Z",
    "2026-11-02T05:00:00.000Z",
    sleepValues(441),
  ),
  syncDay(
    "America/New_York",
    "2026-11-02T05:00:00.000Z",
    "2026-11-03T05:00:00.000Z",
    sleepValues(451),
  ),
);

const heartRate: MetricObservation[] = [0, 1, 2, 3, 4].map((minute) => ({
  metricKey: "heart_rate",
  observedAt: new Date(Date.parse("2026-09-01T00:00:00.000Z") + minute * 60_000).toISOString(),
  unit: "bpm",
  value: { state: "observed", value: 60 + minute },
}));
const heartCoverage: CoverageEvidence[] = [
  {
    endAt: "2026-09-01T22:00:00.000Z",
    metricKey: "heart_rate",
    sourceScope: "daily:UTC",
    startAt: "2026-08-31T22:00:00.000Z",
    state: "fetched_present",
  },
];
const zeroSteps: MetricObservation = {
  metricKey: "steps",
  observedAt: "2026-09-01T00:00:00.000Z",
  unit: "count",
  value: { state: "observed", value: 0 },
};
const series = archive([...heartRate, zeroSteps], heartCoverage);

const closeCallbacks: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(closeCallbacks.splice(0).map((close) => close()));
});

describe("ZeppLens MCP server", () => {
  test("workout tools call the archive instead of returning placeholders", async () => {
    const client = await connectClient(series);
    const result = await client.callTool({
      name: "workout_list",
      arguments: { startAt: "2026-09-01T00:00:00.000Z", endAt: "2026-09-04T00:00:00.000Z" },
    });
    expect(result.structuredContent).toEqual({
      fetchedUntil: "2026-09-04T00:00:00.000Z",
      items: [],
      nextOffset: null,
      state: "fetched_empty",
    });
    const detail = await client.callTool({
      name: "workout_detail",
      arguments: { workoutId: "a".repeat(64) },
    });
    expect(detail.structuredContent).toEqual({ workout: null });
  });

  test("answers every tool with a setup hint until the archive exists, then reads it", async () => {
    let current: ReadModel | null = null;
    const client = await connectClient(async () => current);
    const calls = [
      { name: "health_status" },
      {
        arguments: {
          endAt: "2026-09-02T00:00:00.000Z",
          metricKey: "steps",
          startAt: "2026-09-01T00:00:00.000Z",
        },
        name: "metric_series",
      },
      { arguments: { date: "2026-09-01", utcOffsetMinutes: 0 }, name: "daily_summary" },
      {
        arguments: { endDate: "2026-09-02", startDate: "2026-09-01", utcOffsetMinutes: 0 },
        name: "sleep_sessions",
      },
      { arguments: { date: "2026-09-01", utcOffsetMinutes: 0 }, name: "sleep_detail" },
      {
        arguments: { endAt: "2026-09-04T00:00:00.000Z", startAt: "2026-09-01T00:00:00.000Z" },
        name: "workout_list",
      },
      { arguments: { workoutId: "a".repeat(64) }, name: "workout_detail" },
      {
        arguments: { endAt: "2026-09-02T00:00:00.000Z", startAt: "2026-09-01T00:00:00.000Z" },
        name: "recovery_metrics",
      },
      {
        arguments: { endAt: "2026-09-02T00:00:00.000Z", startAt: "2026-09-01T00:00:00.000Z" },
        name: "data_coverage",
      },
    ];
    const { tools } = await client.listTools();
    expect(calls.map((call) => call.name)).toEqual(tools.map((tool) => tool.name));
    for (const call of calls) {
      const result = await client.callTool(call);
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      expect(result.content).toEqual([{ text: noArchiveMessage, type: "text" }]);
    }
    expect(noArchiveMessage).toContain("zepplens setup --open");

    current = series;
    for (const call of calls) {
      const result = await client.callTool(call);
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toBeDefined();
    }
    const status = await client.callTool({ name: "health_status" });
    expect(status.structuredContent).toEqual(series.status());
  });

  test("publishes the complete bounded read-only tool surface", async () => {
    const client = await connectClient(series);
    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).toEqual([
      "health_status",
      "metric_series",
      "daily_summary",
      "sleep_sessions",
      "sleep_detail",
      "workout_list",
      "workout_detail",
      "recovery_metrics",
      "data_coverage",
    ]);
    for (const tool of tools) {
      expect(tool.annotations).toMatchObject({
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
      });
      expect(tool.description).toContain("Missing values");
    }
    for (const name of ["metric_series", "sleep_sessions", "recovery_metrics", "data_coverage"]) {
      expect(tools.find((tool) => tool.name === name)?.description).toContain("truncated");
    }
    for (const name of ["daily_summary", "sleep_sessions", "sleep_detail", "metric_series"]) {
      expect(tools.find((tool) => tool.name === name)?.description).toContain("not_fetched");
    }
  });

  test("returns structured status and preserves an observed zero", async () => {
    const client = await connectClient(series);
    const status = await client.callTool({ name: "health_status" });
    expect(status.structuredContent).toEqual(series.status());

    const result = await client.callTool({
      arguments: {
        endAt: "2026-09-02T00:00:00.000Z",
        limit: 20,
        metricKey: "steps",
        startAt: "2026-09-01T00:00:00.000Z",
      },
      name: "metric_series",
    });
    expect(result.structuredContent).toEqual({
      coverage: [],
      coverageTruncated: false,
      nextStartAt: null,
      observations: [zeroSteps],
      truncated: false,
    });
  });

  test("daily tools tell a fetched-empty day from a never-fetched day", async () => {
    const client = await connectClient(newYork);
    const empty = await client.callTool({
      arguments: { date: "2026-09-02", utcOffsetMinutes: 0 },
      name: "daily_summary",
    });
    const never = await client.callTool({
      arguments: { date: "2026-09-03", utcOffsetMinutes: 0 },
      name: "daily_summary",
    });
    expect(empty.isError).toBeFalsy();
    expect(empty.structuredContent).toEqual({
      coverage: Object.fromEntries(dailyMetricKeys.map((key) => [key, "fetched_empty"])),
      date: "2026-09-02",
      metrics: Object.fromEntries(dailyMetricKeys.map((key) => [key, []])),
      utcOffsetMinutes: 0,
      window: {
        basis: "sync_time_zone",
        endAt: "2026-09-03T04:00:00.000Z",
        otherTimeZones: [],
        startAt: "2026-09-02T04:00:00.000Z",
        timeZone: "America/New_York",
        utcOffsetMinutes: -240,
      },
    });
    expect(never.structuredContent).toEqual({
      coverage: Object.fromEntries(dailyMetricKeys.map((key) => [key, "not_fetched"])),
      date: "2026-09-03",
      metrics: Object.fromEntries(dailyMetricKeys.map((key) => [key, []])),
      utcOffsetMinutes: 0,
      window: {
        basis: "utc_offset",
        endAt: "2026-09-04T00:00:00.000Z",
        otherTimeZones: [],
        startAt: "2026-09-03T00:00:00.000Z",
        timeZone: null,
        utcOffsetMinutes: 0,
      },
    });

    const present = await client.callTool({
      arguments: { date: "2026-09-01", utcOffsetMinutes: 0 },
      name: "daily_summary",
    });
    const content = present.structuredContent as {
      coverage: Record<string, string>;
      metrics: Record<string, MetricObservation[]>;
    };
    expect(content.coverage.steps).toBe("fetched_present");
    expect(content.coverage.distance_meters).toBe("fetched_empty");
    expect(content.metrics.steps).toEqual([
      {
        metricKey: "steps",
        observedAt: "2026-09-01T04:00:00.000Z",
        unit: "count",
        value: { state: "observed", value: 1_000 },
      },
    ]);
    expect(content.metrics.distance_meters).toEqual([]);

    const sleep = await client.callTool({
      arguments: { date: "2026-09-02", utcOffsetMinutes: 0 },
      name: "sleep_detail",
    });
    expect((sleep.structuredContent as { coverage: unknown }).coverage).toEqual({
      sleep_awake_minutes: "fetched_empty",
      sleep_deep_minutes: "fetched_empty",
      sleep_light_minutes: "fetched_empty",
      sleep_total_minutes: "fetched_empty",
    });
  });

  test("attributes daily points to the sync-timezone day whatever offset the caller passes", async () => {
    const client = await connectClient(newYork);
    for (const utcOffsetMinutes of [-840, -300, 0, 840]) {
      const detail = await client.callTool({
        arguments: { date: "2026-08-31", utcOffsetMinutes },
        name: "sleep_detail",
      });
      const content = detail.structuredContent as {
        metrics: Record<string, MetricObservation[]>;
        utcOffsetMinutes: number;
      };
      expect(content.utcOffsetMinutes).toBe(utcOffsetMinutes);
      expect(content.metrics.sleep_total_minutes?.map((point) => point.value)).toEqual([
        { state: "observed", value: 400 },
      ]);
    }

    // 2026-08-30 was never fetched; an offset window reaching into 08-31 must not borrow its night.
    const borrowed = await client.callTool({
      arguments: { date: "2026-08-30", utcOffsetMinutes: -300 },
      name: "sleep_detail",
    });
    expect(borrowed.structuredContent).toMatchObject({
      coverage: { sleep_total_minutes: "not_fetched" },
      metrics: { sleep_total_minutes: [] },
      window: { basis: "utc_offset", startAt: "2026-08-30T05:00:00.000Z" },
    });
  });

  test("sleep sessions follow each sync day across a daylight-saving change", async () => {
    const client = await connectClient(newYork);
    const result = await client.callTool({
      arguments: { endDate: "2026-11-02", startDate: "2026-10-31", utcOffsetMinutes: -300 },
      name: "sleep_sessions",
    });
    const content = result.structuredContent as {
      nextStartDate: string | null;
      sessions: Array<{
        coverage: Record<string, string>;
        date: string;
        metrics: Record<string, MetricObservation[]>;
        window: { endAt: string; startAt: string; utcOffsetMinutes: number };
      }>;
      truncated: boolean;
    };
    expect(content.truncated).toBe(false);
    expect(content.nextStartDate).toBeNull();
    expect(
      content.sessions.map((session) => ({
        date: session.date,
        total: session.metrics.sleep_total_minutes?.map((point) => point.value),
        window: [session.window.startAt, session.window.endAt, session.window.utcOffsetMinutes],
      })),
    ).toEqual([
      {
        date: "2026-10-31",
        total: [{ state: "observed", value: 431 }],
        window: ["2026-10-31T04:00:00.000Z", "2026-11-01T04:00:00.000Z", -240],
      },
      {
        date: "2026-11-01",
        total: [{ state: "observed", value: 441 }],
        window: ["2026-11-01T04:00:00.000Z", "2026-11-02T05:00:00.000Z", -240],
      },
      {
        date: "2026-11-02",
        total: [{ state: "observed", value: 451 }],
        window: ["2026-11-02T05:00:00.000Z", "2026-11-03T05:00:00.000Z", -300],
      },
    ]);
  });

  test("sleep sessions mark a limit cut and say where to continue", async () => {
    const client = await connectClient(newYork);
    const result = await client.callTool({
      arguments: { endDate: "2026-09-03", limit: 2, startDate: "2026-08-31", utcOffsetMinutes: 0 },
      name: "sleep_sessions",
    });
    const content = result.structuredContent as {
      nextStartDate: string | null;
      sessions: Array<{ coverage: Record<string, string>; date: string }>;
      truncated: boolean;
    };
    expect(content.sessions.map((session) => session.date)).toEqual(["2026-08-31", "2026-09-01"]);
    expect(content.truncated).toBe(true);
    expect(content.nextStartDate).toBe("2026-09-02");
  });

  test("metric series marks truncation with a continuation start and carries coverage", async () => {
    const client = await connectClient(series);
    const range = { endAt: "2026-09-02T00:00:00.000Z", startAt: "2026-09-01T00:00:00.000Z" };
    const cut = await client.callTool({
      arguments: { ...range, limit: 3, metricKey: "heart_rate" },
      name: "metric_series",
    });
    expect(cut.structuredContent).toEqual({
      coverage: heartCoverage,
      coverageTruncated: false,
      nextStartAt: "2026-09-01T00:03:00.000Z",
      observations: heartRate.slice(0, 3),
      truncated: true,
    });
    const rest = await client.callTool({
      arguments: {
        ...range,
        limit: 3,
        metricKey: "heart_rate",
        startAt: "2026-09-01T00:03:00.000Z",
      },
      name: "metric_series",
    });
    expect(rest.structuredContent).toMatchObject({
      nextStartAt: null,
      observations: heartRate.slice(3),
      truncated: false,
    });
    const exact = await client.callTool({
      arguments: { ...range, limit: 5, metricKey: "heart_rate" },
      name: "metric_series",
    });
    expect(exact.structuredContent).toMatchObject({ nextStartAt: null, truncated: false });
  });

  test("recovery metrics report per-key truncation", async () => {
    const client = await connectClient(series);
    const result = await client.callTool({
      arguments: {
        endAt: "2026-09-02T00:00:00.000Z",
        limit: 2,
        startAt: "2026-09-01T00:00:00.000Z",
      },
      name: "recovery_metrics",
    });
    const content = result.structuredContent as {
      metrics: Record<string, unknown[]>;
      nextStartAt: Record<string, string | null>;
      truncated: Record<string, boolean>;
    };
    expect(content.metrics.heart_rate).toEqual(heartRate.slice(0, 2));
    expect(content.truncated.heart_rate).toBe(true);
    expect(content.nextStartAt.heart_rate).toBe("2026-09-01T00:02:00.000Z");
    expect(content.truncated.vo2_max).toBe(false);
    expect(content.nextStartAt.vo2_max).toBeNull();
    expect(Object.keys(content.truncated)).toEqual(Object.keys(content.metrics));
  });

  test("returns bounded coverage evidence without raw records and flags a limit cut", async () => {
    const client = await connectClient(newYork);
    const range = { endAt: "2026-09-02T00:00:00.000Z", startAt: "2026-09-01T00:00:00.000Z" };
    const coverage = await client.callTool({
      arguments: { ...range, limit: 20, metricKey: "steps" },
      name: "data_coverage",
    });
    expect(coverage.structuredContent).toEqual({
      intervals: [
        {
          endAt: "2026-09-01T04:00:00.000Z",
          metricKey: "steps",
          sourceScope: "daily:America/New_York",
          startAt: "2026-08-31T04:00:00.000Z",
          state: "fetched_present",
        },
        {
          endAt: "2026-09-02T04:00:00.000Z",
          metricKey: "steps",
          sourceScope: "daily:America/New_York",
          startAt: "2026-09-01T04:00:00.000Z",
          state: "fetched_present",
        },
      ],
      truncated: false,
    });
    const cut = await client.callTool({
      arguments: { ...range, limit: 1, metricKey: "steps" },
      name: "data_coverage",
    });
    expect(cut.structuredContent).toMatchObject({ truncated: true });
    expect((cut.structuredContent as { intervals: unknown[] }).intervals).toHaveLength(1);
  });

  test("rejects an unknown metric key instead of answering with an empty series", async () => {
    const client = await connectClient(series);
    const range = { endAt: "2026-09-02T00:00:00.000Z", startAt: "2026-09-01T00:00:00.000Z" };
    const results = [
      await client.callTool({
        arguments: { ...range, metricKey: "heart_rate_bpm" },
        name: "metric_series",
      }),
      await client.callTool({
        arguments: { ...range, metricKey: "heart_rate_bpm" },
        name: "data_coverage",
      }),
    ];
    for (const result of results) {
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      expect(JSON.stringify(result.content)).toContain(
        'Unknown metric key \\"heart_rate_bpm\\": not a ZeppLens metric',
      );
    }
  });

  test("accepts every metric key a source writes and derives recovery keys from them", async () => {
    const client = await connectClient(series);
    const range = { endAt: "2026-09-02T00:00:00.000Z", startAt: "2026-09-01T00:00:00.000Z" };
    for (const metricKey of healthMetricKeys) {
      const result = await client.callTool({
        arguments: { ...range, metricKey },
        name: "metric_series",
      });
      expect({ isError: result.isError ?? false, metricKey }).toEqual({
        isError: false,
        metricKey,
      });
    }
    for (const metricKey of coverageMetricKeys) {
      const result = await client.callTool({
        arguments: { ...range, metricKey },
        name: "data_coverage",
      });
      expect({ isError: result.isError ?? false, metricKey }).toEqual({
        isError: false,
        metricKey,
      });
    }
    const recovery = await client.callTool({ arguments: range, name: "recovery_metrics" });
    expect(Object.keys((recovery.structuredContent as { metrics: object }).metrics).sort()).toEqual(
      healthMetricKeys
        .filter((key) => !(dailyMetricKeys as readonly string[]).includes(key))
        .sort(),
    );
  });

  test("reads a calendar day from one sync time zone when the archive has several", async () => {
    // The user synced in Budapest, then travelled and synced in New York: both scopes hold 09-01.
    const travelled = combine(
      syncDay(
        "Europe/Budapest",
        "2026-08-31T22:00:00.000Z",
        "2026-09-01T22:00:00.000Z",
        sleepValues(410, 900),
      ),
      syncDay(
        "America/New_York",
        "2026-09-01T04:00:00.000Z",
        "2026-09-02T04:00:00.000Z",
        sleepValues(420, 1_000),
      ),
    );
    const client = await connectClient(travelled);
    const day = await client.callTool({
      arguments: { date: "2026-09-01", utcOffsetMinutes: 0 },
      name: "daily_summary",
    });
    const content = day.structuredContent as {
      metrics: Record<string, MetricObservation[]>;
      window: Record<string, unknown>;
    };
    expect(content.window).toEqual({
      basis: "sync_time_zone",
      endAt: "2026-09-01T22:00:00.000Z",
      otherTimeZones: ["America/New_York"],
      startAt: "2026-08-31T22:00:00.000Z",
      timeZone: "Europe/Budapest",
      utcOffsetMinutes: 120,
    });
    expect(content.metrics.steps?.map((point) => [point.observedAt, point.value])).toEqual([
      ["2026-08-31T22:00:00.000Z", { state: "observed", value: 900 }],
    ]);
    expect(content.metrics.sleep_total_minutes).toHaveLength(1);
  });

  test("prefers the sync time zone that holds the day's data and never borrows another date's point", async () => {
    // Pacific/Kiritimati (UTC+14) 09-01 starts at 08-31T10:00Z; Pacific/Pago_Pago (UTC-11) 08-31
    // starts an hour later, inside it. Kiritimati's 09-01 failed; Pago Pago also recorded 09-01.
    const kiritimati = syncDay(
      "Pacific/Kiritimati",
      "2026-08-31T10:00:00.000Z",
      "2026-09-01T10:00:00.000Z",
      null,
    );
    const extreme = combine(
      {
        intervals: kiritimati.intervals.map((interval) => ({ ...interval, state: "failed" })),
        points: [],
      },
      syncDay(
        "Pacific/Pago_Pago",
        "2026-08-31T11:00:00.000Z",
        "2026-09-01T11:00:00.000Z",
        sleepValues(400, 700),
      ),
      syncDay(
        "Pacific/Pago_Pago",
        "2026-09-01T11:00:00.000Z",
        "2026-09-02T11:00:00.000Z",
        sleepValues(430, 800),
      ),
    );
    const client = await connectClient(extreme);
    const day = await client.callTool({
      arguments: { date: "2026-09-01", utcOffsetMinutes: 0 },
      name: "daily_summary",
    });
    expect(day.structuredContent).toMatchObject({
      coverage: { steps: "fetched_present" },
      metrics: {
        steps: [
          {
            observedAt: "2026-09-01T11:00:00.000Z",
            value: { state: "observed", value: 800 },
          },
        ],
      },
      window: { otherTimeZones: ["Pacific/Kiritimati"], timeZone: "Pacific/Pago_Pago" },
    });

    // With only Kiritimati's 09-01 on record, Pago Pago's 08-31 point inside its window is not 09-01.
    const onlyKiritimati = await connectClient(
      combine(
        syncDay(
          "Pacific/Kiritimati",
          "2026-08-31T10:00:00.000Z",
          "2026-09-01T10:00:00.000Z",
          sleepValues(410, 600),
        ),
        syncDay(
          "Pacific/Pago_Pago",
          "2026-08-31T11:00:00.000Z",
          "2026-09-01T11:00:00.000Z",
          sleepValues(400, 700),
        ),
      ),
    );
    const borrowed = await onlyKiritimati.callTool({
      arguments: { date: "2026-09-01", utcOffsetMinutes: 0 },
      name: "daily_summary",
    });
    expect(
      (borrowed.structuredContent as { metrics: Record<string, MetricObservation[]> }).metrics
        .steps,
    ).toEqual([
      {
        metricKey: "steps",
        observedAt: "2026-08-31T10:00:00.000Z",
        unit: "count",
        value: { state: "observed", value: 600 },
      },
    ]);
  });

  test("metric series pages never split one instant, so paging always progresses", async () => {
    // Old archives hold an `unknown`-unit unsupported marker next to the observed point.
    const marker = (observedAt: string): MetricObservation => ({
      metricKey: "steps",
      observedAt,
      unit: "unknown",
      value: { reason: "unsupported", state: "missing" },
    });
    const observed = (observedAt: string, value: number): MetricObservation => ({
      metricKey: "steps",
      observedAt,
      unit: "count",
      value: { state: "observed", value },
    });
    const days = ["2026-09-01", "2026-09-02", "2026-09-03", "2026-09-04"].map(
      (date) => `${date}T00:00:00.000Z`,
    );
    const full = [
      observed(days[0] as string, 1),
      marker(days[0] as string),
      observed(days[1] as string, 2),
      observed(days[2] as string, 3),
      marker(days[2] as string),
      observed(days[3] as string, 4),
    ];
    const client = await connectClient(archive(full, []));
    const range = { endAt: "2026-09-05T00:00:00.000Z", metricKey: "steps" };

    const first = await client.callTool({
      arguments: { ...range, limit: 1, startAt: days[0] },
      name: "metric_series",
    });
    expect(first.structuredContent).toMatchObject({
      nextStartAt: days[1],
      observations: full.slice(0, 2),
      truncated: true,
    });

    for (const limit of [1, 2, 3, 4, 5, 6]) {
      const pages: MetricObservation[][] = [];
      let startAt: string | null = days[0] as string;
      while (startAt !== null) {
        const page = (
          await client.callTool({ arguments: { ...range, limit, startAt }, name: "metric_series" })
        ).structuredContent as {
          nextStartAt: string | null;
          observations: MetricObservation[];
          truncated: boolean;
        };
        expect(page.truncated).toBe(page.nextStartAt !== null);
        if (page.nextStartAt !== null) expect(page.nextStartAt > startAt).toBe(true);
        expect(pages.length).toBeLessThan(full.length);
        pages.push(page.observations);
        startAt = page.nextStartAt;
      }
      expect({ limit, series: pages.flat() }).toEqual({ limit, series: full });
    }
  });
});

async function connectClient(query: ReadModel | ZeppLensArchiveResolver): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createZeppLensMcpServer(query);
  const client = new Client({ name: "zepplens-test", version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  closeCallbacks.push(async () => {
    await client.close();
    await server.close();
  });
  return client;
}
