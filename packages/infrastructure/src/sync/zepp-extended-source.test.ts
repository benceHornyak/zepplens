import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { SyncHealthData } from "@zepplens/application";
import { applyMigrations } from "../database/migrations";
import { SqliteHealthQuery } from "../database/sqlite-health-query";
import { SqliteSyncRepository } from "../database/sqlite-sync-repository";
import { combineSyncSources } from "./combined-source";
import { ZeppBandDataSource } from "./zepp-band-data-source";
import { ZeppExtendedSource } from "./zepp-extended-source";
import { ZeppSyncError } from "./zepp-sync-error";

const credentials = {
  accountId: "123",
  regionOrigin: "https://api-mifit-de2.zepp.com",
  token: "test",
};
const now = () => new Date("2026-09-04T12:00:00.000Z");

test("stream cursors are independent and unsupported is not fetched-empty", async () => {
  const requests: URL[] = [];
  const source = new ZeppExtendedSource(credentials, {
    now,
    fetch: async (r) => {
      const u = new URL(r.url);
      requests.push(u);
      if (u.searchParams.get("eventType") === "weight") return new Response(null, { status: 404 });
      return Response.json(
        u.pathname.endsWith("history.json")
          ? { code: 1, data: { summary: [], next: -1 } }
          : { items: [] },
      );
    },
  });
  const batches = [];
  for await (const batch of source.fetch({
    cursors: [
      {
        endpoint: "statistics",
        sourceScope: "extended:training",
        value: "2026-09-03T00:00:00.000Z",
      },
    ],
  }))
    batches.push(batch);
  expect(
    requests.find((u) => u.pathname.endsWith("SPORT_LOAD"))?.searchParams.get("startDay"),
  ).toBe("2026-08-27");
  expect(requests.find((u) => u.pathname.endsWith("VO2_MAX"))?.searchParams.get("startDay")).toBe(
    "2026-08-05",
  );
  expect(batches.find((b) => b.cursor.sourceScope === "extended:weight")?.coverage[0]?.state).toBe(
    "not_fetched",
  );
  expect(
    batches.find((b) => b.cursor.sourceScope === "extended:weight")?.metrics[0]?.value,
  ).toEqual({ state: "missing", reason: "unsupported" });
});

test("unverified body units fail closed rather than guessing kilograms", async () => {
  const source = new ZeppExtendedSource(credentials, {
    now,
    fetch: async (r) =>
      Response.json(
        new URL(r.url).searchParams.get("eventType") === "weight"
          ? { items: [{ timestamp: 1788436800000, value: { weight: 70 } }] }
          : { items: [] },
      ),
  });
  await expect(async () => {
    for await (const _ of source.fetch({ cursors: [] })) {
    }
  }).toThrow("unit is unverified");
});

test("extended sources normalize readiness and load and fetch sanitized workout detail", async () => {
  const requests: URL[] = [];
  const source = new ZeppExtendedSource(credentials, {
    now,
    fetch: async (request) => {
      const u = new URL(request.url);
      requests.push(u);
      if (u.pathname.includes("WatchSportStatistics"))
        expect(Number(u.searchParams.get("limit"))).toBeLessThanOrEqual(900);
      if (u.pathname.endsWith("history.json"))
        return Response.json({
          code: 1,
          data: {
            next: -1,
            summary: [
              {
                trackid: "1788436800",
                source: "run.gps",
                type: 1,
                run_time: "600",
                end_time: "1788437400",
                dis: "1000",
                calorie: "50",
                avg_heart_rate: "120",
                location: "private",
                city: "private",
              },
            ],
          },
        });
      if (u.pathname.endsWith("detail.json"))
        return Response.json({
          code: 1,
          data: {
            trackid: 1788436800,
            source: "run.gps",
            longitude_latitude: "private",
            heart_rate: "-2,120;1,2;1,-1",
          },
        });
      if (u.pathname.endsWith("SPORT_LOAD"))
        return Response.json({
          items: [{ dayId: "2026-09-03", currnetDayTrainLoad: 0, generatedTime: 1788436800000 }],
          next: 0,
        });
      if (u.searchParams.get("eventType") === "readiness")
        return Response.json({
          items: [
            { timestamp: 1788436800000, value: { rdnsScore: 75, sleepRHR: 60, sleepHRV: 45 } },
          ],
          next: 0,
        });
      return Response.json({ items: [], next: 0 });
    },
  });
  const batches = [];
  for await (const b of source.fetch({ cursors: [] })) batches.push(b);
  expect(batches.flatMap((b) => b.metrics)).toContainEqual(
    expect.objectContaining({ metricKey: "training_load", value: { state: "observed", value: 0 } }),
  );
  expect(batches.flatMap((b) => b.metrics)).toContainEqual(
    expect.objectContaining({
      metricKey: "readiness_score",
      value: { state: "observed", value: 75 },
    }),
  );
  const workouts = batches.flatMap((b) => b.workouts ?? []);
  expect(workouts).toHaveLength(1);
  expect(workouts[0]).toMatchObject({
    durationSeconds: 600,
    distanceMeters: 1000,
    detailState: "fetched",
    detailHeartRate: { encodedPoints: 3, minimumBpm: 120, maximumBpm: 122 },
  });
  expect(JSON.stringify(batches)).not.toContain("private");
  expect(requests.some((u) => u.pathname.endsWith("detail.json"))).toBe(true);
});

test("malformed metric payload never becomes fetched-empty or advances cursor", async () => {
  const source = new ZeppExtendedSource(credentials, {
    now,
    fetch: async () => Response.json({ unexpected: true }),
  });
  await expect(async () => {
    for await (const _ of source.fetch({ cursors: [] })) {
    }
  }).toThrow("shape");
});

test("rejects stalled workout pagination instead of claiming full coverage", async () => {
  const source = new ZeppExtendedSource(credentials, {
    now,
    fetch: async (r) =>
      new URL(r.url).pathname.endsWith("history.json")
        ? Response.json({
            code: 1,
            data: { next: Math.floor(now().getTime() / 1000), summary: [] },
          })
        : Response.json({ items: [] }),
  });
  await expect(async () => {
    for await (const _ of source.fetch({ cursors: [] })) {
    }
  }).toThrow("pagination");
});

async function syncInto(db: Database, source: ZeppExtendedSource, runId: string) {
  const repo = new SqliteSyncRepository(db);
  await repo.beginRun(runId, now().toISOString());
  for await (const batch of source.fetch({ cursors: await repo.loadCursors() }))
    await repo.commitBatch(runId, batch);
  await repo.finishRun(runId, "succeeded", now().toISOString());
}

test("unsupported streams mark missing rows with each metric's declared unit", async () => {
  const source = new ZeppExtendedSource(credentials, {
    now,
    fetch: async (r) => {
      const u = new URL(r.url);
      if (
        u.searchParams.get("eventType") === "Charge" ||
        u.searchParams.get("eventType") === "readiness"
      )
        return new Response(null, { status: 404 });
      return Response.json(
        u.pathname.endsWith("history.json")
          ? { code: 1, data: { summary: [], next: -1 } }
          : { items: [] },
      );
    },
  });
  const missing = [];
  for await (const batch of source.fetch({ cursors: [] }))
    missing.push(...batch.metrics.filter((m) => m.value.state === "missing"));
  expect(missing.map((m) => [m.metricKey, m.unit])).toEqual([
    ["readiness_score", "score"],
    ["resting_heart_rate", "bpm"],
    ["hrv_ms", "ms"],
    ["recovery_time_hours", "h"],
    ["body_charge", "score"],
  ]);
});

test("a later observed point at the same timestamp replaces the unsupported marker", async () => {
  using db = new Database(":memory:");
  applyMigrations(db);
  let vo2Supported = false;
  const source = new ZeppExtendedSource(credentials, {
    now,
    fetch: async (r) => {
      const u = new URL(r.url);
      if (u.pathname.endsWith("VO2_MAX"))
        return vo2Supported
          ? Response.json({ items: [{ dayId: "2026-08-05", vo2Max: 48 }] })
          : new Response(null, { status: 404 });
      return Response.json(
        u.pathname.endsWith("history.json")
          ? { code: 1, data: { summary: [], next: -1 } }
          : { items: [] },
      );
    },
  });
  const range = {
    metricKey: "vo2_max",
    startAt: "2026-08-01T00:00:00.000Z",
    endAt: "2026-09-05T00:00:00.000Z",
    limit: 10,
  };
  await syncInto(db, source, "first");
  const query = new SqliteHealthQuery(db);
  expect(query.metricSeries(range)).toEqual([
    {
      metricKey: "vo2_max",
      observedAt: "2026-08-05T00:00:00.000Z",
      unit: "ml/kg/min",
      value: { state: "missing", reason: "unsupported" },
    },
  ]);
  // A fresh window (no cursor) starts at the same instant as the marker.
  db.run("DELETE FROM sync_cursors");
  vo2Supported = true;
  await syncInto(db, source, "second");
  expect(query.metricSeries(range)).toEqual([
    {
      metricKey: "vo2_max",
      observedAt: "2026-08-05T00:00:00.000Z",
      unit: "ml/kg/min",
      value: { state: "observed", value: 48 },
    },
  ]);
});

test("a zero-workout sync reads as empty through the sync instant", async () => {
  using db = new Database(":memory:");
  applyMigrations(db);
  const source = new ZeppExtendedSource(credentials, {
    now,
    fetch: async (r) =>
      Response.json(
        new URL(r.url).pathname.endsWith("history.json")
          ? { code: 1, data: { summary: [], next: -1 } }
          : { items: [] },
      ),
  });
  await syncInto(db, source, "run");
  const workouts = (startAt: string, endAt: string) =>
    new SqliteHealthQuery(db).workouts({ startAt, endAt, limit: 20 });
  // The dashboard asks for the last 30 days up to page-load time, after the sync instant:
  // empty through the sync, unknown after it.
  expect(workouts("2026-08-05T12:00:30.000Z", "2026-09-04T12:00:30.000Z")).toEqual({
    fetchedUntil: "2026-09-04T12:00:00.000Z",
    items: [],
    nextOffset: null,
    state: "partially_fetched",
  });
  expect(workouts("2026-08-05T12:00:30.000Z", "2026-09-04T12:00:00.000Z")).toEqual({
    fetchedUntil: "2026-09-04T12:00:00.000Z",
    items: [],
    nextOffset: null,
    state: "fetched_empty",
  });
  expect(workouts("2026-07-01T00:00:00.000Z", "2026-07-30T00:00:00.000Z").state).toBe(
    "not_fetched",
  );
});

test("normalizes live VO2_MAX run/walking fields and treats zero sentinels as unmeasured", async () => {
  const source = new ZeppExtendedSource(credentials, {
    now,
    fetch: async (r) => {
      const u = new URL(r.url);
      if (u.pathname.endsWith("VO2_MAX")) {
        return Response.json({
          items: [
            { dayId: "2026-09-01", vo2_max_run: 51.4, vo2_max_walking: 0 },
            { dayId: "2026-09-02", vo2_max_run: 0, vo2_max_walking: 44.2 },
            { dayId: "2026-09-03", vo2_max_run: 0, vo2_max_walking: 0 },
          ],
        });
      }
      return Response.json(
        u.pathname.endsWith("history.json")
          ? { code: 1, data: { summary: [], next: -1 } }
          : { items: [] },
      );
    },
  });
  const batches = [];
  for await (const batch of source.fetch({ cursors: [] })) batches.push(batch);
  const vo2Batch = batches.find((b) => b.cursor.sourceScope === "extended:vo2");
  expect(vo2Batch?.coverage[0]?.state).toBe("fetched_present");
  expect(vo2Batch?.metrics.map((m) => [m.observedAt, m.value])).toEqual([
    ["2026-09-01T00:00:00.000Z", { state: "observed", value: 51.4 }],
    ["2026-09-02T00:00:00.000Z", { state: "observed", value: 44.2 }],
  ]);
});

test("rejects negative or unrecognized VO2_MAX payloads instead of guessing", async () => {
  const makeSource = (items: unknown[]) =>
    new ZeppExtendedSource(credentials, {
      now,
      fetch: async (r) => {
        const u = new URL(r.url);
        if (u.pathname.endsWith("VO2_MAX")) return Response.json({ items });
        return Response.json(
          u.pathname.endsWith("history.json")
            ? { code: 1, data: { summary: [], next: -1 } }
            : { items: [] },
        );
      },
    });
  await expect(async () => {
    for await (const _ of makeSource([
      { dayId: "2026-09-01", vo2_max_run: 48, vo2_max_walking: -1 },
    ]).fetch({ cursors: [] })) {
    }
  }).toThrow("Metric value is invalid");
  await expect(async () => {
    for await (const _ of makeSource([{ dayId: "2026-09-01", somethingElse: 48 }]).fetch({
      cursors: [],
    })) {
    }
  }).toThrow("no recognized measurements");
});

test("chunked workout backfill resumes after failure, records failed coverage, and leaves forward cursors untouched", async () => {
  using db = new Database(":memory:");
  applyMigrations(db);
  const repo = new SqliteSyncRepository(db);
  const run = async (source: ZeppExtendedSource, runId: string) => {
    await repo.beginRun(runId, now().toISOString());
    try {
      for await (const batch of source.fetch({ cursors: await repo.loadCursors() })) {
        await repo.commitBatch(runId, batch);
      }
      await repo.finishRun(runId, "succeeded", now().toISOString());
    } catch (error) {
      await repo.finishRun(runId, "failed", now().toISOString());
      throw error;
    }
  };

  // Seed an existing forward sync first so forward cursors exist at 2026-09-04T12:00:00.000Z.
  const workoutRow = (iso: string, meters: number) => {
    const startSec = Math.floor(Date.parse(iso) / 1000);
    return {
      trackid: String(startSec),
      source: "run.gps",
      type: 1,
      run_time: "3000",
      end_time: String(startSec + 3000),
      dis: String(meters),
      calorie: "650",
      avg_heart_rate: "152",
      max_heart_rate: "174",
    };
  };
  const allWorkouts = [
    workoutRow("2026-09-01T07:00:00.000Z", 5000),
    workoutRow("2026-07-15T07:00:00.000Z", 10000),
    workoutRow("2026-05-10T07:00:00.000Z", 8200),
  ];
  const makeFetch = (failChunkContainingSec?: number) => {
    const workoutWindows: [number, number][] = [];
    const fn = async (request: Request) => {
      const u = new URL(request.url);
      if (u.pathname.endsWith("history.json")) {
        const startSec = Number(u.searchParams.get("startTrackId"));
        const stopSec = Number(u.searchParams.get("stopTrackId"));
        workoutWindows.push([startSec, stopSec]);
        if (
          failChunkContainingSec !== undefined &&
          failChunkContainingSec >= startSec &&
          failChunkContainingSec <= stopSec
        ) {
          return new Response("upstream error", { status: 503 });
        }
        const summary = allWorkouts.filter(
          (w) => Number(w.trackid) >= startSec && Number(w.trackid) <= stopSec,
        );
        return Response.json({ code: 1, data: { next: -1, summary } });
      }
      if (u.pathname.endsWith("detail.json")) {
        return Response.json({
          code: 1,
          data: {
            trackid: Number(u.searchParams.get("trackid")),
            source: u.searchParams.get("source"),
            heart_rate: "0,150;1,5",
          },
        });
      }
      return Response.json({ items: [], next: 0 });
    };
    return { fn, workoutWindows };
  };

  // Forward sync establishes forward cursors.
  await run(new ZeppExtendedSource(credentials, { now, fetch: makeFetch().fn }), "forward-1");
  const forwardCursorsBefore = (await repo.loadCursors()).filter(
    (c) => !c.sourceScope.startsWith("backfill:"),
  );

  // Backfill workouts to 2026-05-01 in 30-day chunks, failing on the chunk holding 2026-07-15.
  const julySec = Math.floor(Date.parse("2026-07-15T07:00:00.000Z") / 1000);
  const firstAttempt = makeFetch(julySec);
  await expect(
    run(
      new ZeppExtendedSource(credentials, {
        now,
        backfillFrom: "2026-05-01",
        backfillChunkDays: 30,
        includeMetrics: false,
        includeWorkouts: true,
        fetch: firstAttempt.fn,
      }),
      "backfill-fail",
    ),
  ).rejects.toThrow("HTTP 503");

  const query = new SqliteHealthQuery(db);
  // Failed interval is recorded honestly as 'failed' and backfill cursor did not pass it.
  const failedCoverage = query
    .coverage({
      startAt: "2026-05-01T00:00:00.000Z",
      endAt: "2026-09-05T00:00:00.000Z",
      metricKey: "workouts",
      limit: 100,
    })
    .filter((c) => c.state === "failed");
  expect(failedCoverage).toHaveLength(1);

  // Forward cursors are completely untouched.
  const forwardCursorsAfterFail = (await repo.loadCursors()).filter(
    (c) => !c.sourceScope.startsWith("backfill:"),
  );
  expect(forwardCursorsAfterFail).toEqual(forwardCursorsBefore);

  // Resume backfill: only retries from the failed chunk backward, heals 'failed' -> 'fetched_present',
  // and fetches pre-history empty chunks cleanly.
  const resumeAttempt = makeFetch();
  await run(
    new ZeppExtendedSource(credentials, {
      now,
      backfillFrom: "2026-04-01",
      backfillChunkDays: 30,
      includeMetrics: false,
      includeWorkouts: true,
      fetch: resumeAttempt.fn,
    }),
    "backfill-resume",
  );
  // First chunk (Aug 5 -> Sep 4) was already committed before failure, so resume didn't refetch it.
  expect(resumeAttempt.workoutWindows.length).toBeGreaterThan(0);
  expect(
    resumeAttempt.workoutWindows.every(
      ([, stopSec]) => stopSec <= Math.floor(Date.parse("2026-08-05T12:00:00.000Z") / 1000),
    ),
  ).toBe(true);

  const page = query.workouts({
    startAt: "2026-04-01T00:00:00.000Z",
    endAt: "2026-09-04T12:00:00.000Z",
    limit: 20,
  });
  expect(page.state).toBe("fetched_present");
  expect(page.fetchedUntil).toBe("2026-09-04T12:00:00.000Z");
  expect(page.items.map((w) => w.distanceMeters)).toEqual([5000, 10000, 8200]);

  // Pre-history empty month reads as fetched_empty with no failed intervals remaining.
  const emptyApril = query.workouts({
    startAt: "2026-04-01T00:00:00.000Z",
    endAt: "2026-05-01T00:00:00.000Z",
    limit: 20,
  });
  expect(emptyApril.state).toBe("fetched_empty");
  expect(
    query
      .coverage({
        startAt: "2026-04-01T00:00:00.000Z",
        endAt: "2026-09-05T00:00:00.000Z",
        metricKey: "workouts",
        limit: 100,
      })
      .filter((c) => c.state === "failed"),
  ).toHaveLength(0);

  // Re-running backfill to an already-covered date makes zero network requests.
  const repeatAttempt = makeFetch();
  await run(
    new ZeppExtendedSource(credentials, {
      now,
      backfillFrom: "2026-05-01",
      backfillChunkDays: 30,
      includeMetrics: false,
      includeWorkouts: true,
      fetch: repeatAttempt.fn,
    }),
    "backfill-noop",
  );
  expect(repeatAttempt.workoutWindows).toHaveLength(0);

  // Extending backfill further back (to 2026-02-01) fetches only 2026-02-01..2026-04-01.
  const deeperAttempt = makeFetch();
  await run(
    new ZeppExtendedSource(credentials, {
      now,
      backfillFrom: "2026-02-01",
      backfillChunkDays: 30,
      includeMetrics: false,
      includeWorkouts: true,
      fetch: deeperAttempt.fn,
    }),
    "backfill-deeper",
  );
  expect(deeperAttempt.workoutWindows.length).toBe(2);
  expect(deeperAttempt.workoutWindows[0]?.[1]).toBe(
    Math.floor(Date.parse("2026-04-01T00:00:00.000Z") / 1000),
  );
  expect((await repo.loadCursors()).filter((c) => !c.sourceScope.startsWith("backfill:"))).toEqual(
    forwardCursorsBefore,
  );
});

test("backfill rejects a future start date", async () => {
  const source = new ZeppExtendedSource(credentials, {
    now,
    backfillFrom: "2026-09-05",
    fetch: async () => Response.json({ items: [] }),
  });
  await expect(async () => {
    for await (const _ of source.fetch({ cursors: [] })) {
    }
  }).toThrow("future");
});

test("Body Charge payload on Charge/real_data decodes valid totals, skips 255 sentinels, marks recovery_time_hours unsupported, and lets workouts and daily data sync", async () => {
  using db = new Database(":memory:");
  applyMigrations(db);
  const summary = btoa(
    JSON.stringify({
      stp: { cal: 310, dis: 6_400, ttl: 8_200 },
    }),
  );
  const day1 = Date.parse("2026-09-02T00:00:00.000Z");
  const day2 = Date.parse("2026-09-03T00:00:00.000Z");
  const fetcher = async (request: Request) => {
    const u = new URL(request.url);
    if (u.searchParams.get("eventType") === "Charge") {
      return Response.json({
        items: [
          // Pre-pairing / unworn day: only 255 sentinels with model physical/mental values.
          {
            userId: "123",
            eventType: "Charge",
            subType: "real_data",
            timestamp: day1,
            value: {
              deviceSource: "1440,2",
              deviceType: "1440,2",
              deviceId: "1440,app",
              startTime: day1,
              timeZone: "1440,Europe/Berlin",
              samples: [
                {
                  s: 0,
                  mental: 79.95,
                  physical: 79.95,
                  total: 255,
                  jsonExtra: '{"fusionStatus":0}',
                },
              ],
            },
          },
          // Paired day: 255 sentinel before wake, then real observed scores including 0.
          {
            userId: "123",
            eventType: "Charge",
            subType: "real_data",
            timestamp: day2,
            value: {
              deviceSource: "1440,2",
              deviceType: "1440,2",
              deviceId: "private-device-id",
              startTime: day2,
              timeZone: "1440,Europe/Berlin",
              samples: [
                {
                  s: 0,
                  mental: 80.7,
                  physical: 82.6,
                  total: 255,
                  jsonExtra: '{"fusionStatus":0}',
                },
                {
                  s: 14_100_000,
                  mental: 85.2,
                  physical: 86.4,
                  total: 86,
                  jsonExtra: '{"fusionStatus":0}',
                },
                {
                  s: 14_160_000,
                  mental: 0,
                  physical: 0,
                  total: 0,
                  jsonExtra: '{"fusionStatus":0}',
                },
                {
                  s: 86_340_000,
                  mental: 66.7,
                  physical: 69.2,
                  total: 68,
                  jsonExtra: '{"fusionStatus":0}',
                },
              ],
            },
          },
        ],
        next: 0,
      });
    }
    if (u.pathname.endsWith("history.json")) {
      return Response.json({
        code: 1,
        data: {
          next: -1,
          summary: [
            {
              trackid: "1788436800",
              source: "run.gps",
              type: 1,
              run_time: "1800",
              end_time: "1788438600",
              dis: "5000",
              calorie: "350",
              avg_heart_rate: "150",
            },
          ],
        },
      });
    }
    if (u.pathname.endsWith("detail.json")) {
      return Response.json({
        code: 1,
        data: {
          trackid: 1788436800,
          source: "run.gps",
          heart_rate: "0,150;1,4",
        },
      });
    }
    if (u.pathname.endsWith("band_data.json")) {
      const date = u.searchParams.get("from_date") ?? "";
      return Response.json({
        data: [
          {
            date_time: date,
            summary: date === "2026-09-03" ? summary : btoa("{}"),
          },
        ],
      });
    }
    return Response.json({ items: [], next: 0 });
  };

  const committed: number[] = [];
  const source = combineSyncSources(
    new ZeppExtendedSource(credentials, { now, fetch: fetcher }),
    new ZeppBandDataSource(credentials, { now, fetch: fetcher, timeZone: "UTC" }),
  );
  const result = await new SyncHealthData(source, new SqliteSyncRepository(db), {
    createRunId: () => "full-sync-charge",
    now,
  }).execute(undefined, (count) => committed.push(count));

  expect(result.status).toBe("succeeded");
  // 5 extended metric streams + 1 workouts batch + 30 daily band batches
  expect(result.batchesCommitted).toBe(36);
  expect(committed.at(-1)).toBe(36);

  const query = new SqliteHealthQuery(db);
  expect(query.status().lastSync?.status).toBe("succeeded");
  expect(
    query.metricSeries({
      metricKey: "body_charge",
      startAt: "2026-08-01T00:00:00.000Z",
      endAt: "2026-09-05T00:00:00.000Z",
      limit: 10,
    }),
  ).toEqual([
    {
      metricKey: "body_charge",
      observedAt: "2026-09-03T03:55:00.000Z",
      unit: "score",
      value: { state: "observed", value: 86 },
    },
    {
      metricKey: "body_charge",
      observedAt: "2026-09-03T03:56:00.000Z",
      unit: "score",
      value: { state: "observed", value: 0 },
    },
    {
      metricKey: "body_charge",
      observedAt: "2026-09-03T23:59:00.000Z",
      unit: "score",
      value: { state: "observed", value: 68 },
    },
  ]);
  expect(
    query.coverage({
      metricKey: "body_charge",
      startAt: "2026-08-01T00:00:00.000Z",
      endAt: "2026-09-05T00:00:00.000Z",
      limit: 10,
    }),
  ).toEqual([
    {
      metricKey: "body_charge",
      sourceScope: "extended:charge",
      startAt: "2026-08-05T00:00:00.000Z",
      endAt: "2026-09-04T12:00:00.000Z",
      state: "fetched_present",
    },
  ]);
  expect(
    query.metricSeries({
      metricKey: "recovery_time_hours",
      startAt: "2026-08-01T00:00:00.000Z",
      endAt: "2026-09-05T00:00:00.000Z",
      limit: 10,
    }),
  ).toEqual([
    {
      metricKey: "recovery_time_hours",
      observedAt: "2026-08-05T00:00:00.000Z",
      unit: "h",
      value: { state: "missing", reason: "unsupported" },
    },
  ]);
  expect(
    query.coverage({
      metricKey: "recovery_time_hours",
      startAt: "2026-08-01T00:00:00.000Z",
      endAt: "2026-09-05T00:00:00.000Z",
      limit: 10,
    }),
  ).toEqual([
    {
      metricKey: "recovery_time_hours",
      sourceScope: "extended:charge",
      startAt: "2026-08-05T00:00:00.000Z",
      endAt: "2026-09-04T12:00:00.000Z",
      state: "not_fetched",
    },
  ]);
  // Raw provenance keeps normalized observed measurements only (no device IDs or 255 sentinels).
  const chargeRaw = db
    .query<{ payload_json: string }, []>(
      "SELECT payload_json FROM raw_records WHERE source_scope = 'extended:charge'",
    )
    .all();
  expect(chargeRaw).toHaveLength(1);
  expect(chargeRaw[0]?.payload_json).not.toContain("private-device-id");
  expect(chargeRaw[0]?.payload_json).not.toContain("fusionStatus");
  expect(chargeRaw[0]?.payload_json).not.toContain("255");
  // Workouts and daily data synced cleanly after Charge/real_data.
  const workouts = query.workouts({
    startAt: "2026-08-05T00:00:00.000Z",
    endAt: "2026-09-04T12:00:00.000Z",
    limit: 10,
  });
  expect(workouts.state).toBe("fetched_present");
  expect(workouts.items).toHaveLength(1);
  expect(
    query.metricSeries({
      metricKey: "steps",
      startAt: "2026-09-03T00:00:00.000Z",
      endAt: "2026-09-04T00:00:00.000Z",
      limit: 10,
    }),
  ).toEqual([
    {
      metricKey: "steps",
      observedAt: "2026-09-03T00:00:00.000Z",
      unit: "count",
      value: { state: "observed", value: 8200 },
    },
  ]);
});

test("Charge/real_data handles sentinel-only Body Charge, mixed records, and fails closed on invalid samples, unverified units, or unknown shapes", async () => {
  const makeChargeSource = (items: unknown[]) =>
    new ZeppExtendedSource(credentials, {
      now,
      fetch: async (request) => {
        const u = new URL(request.url);
        if (u.searchParams.get("eventType") === "Charge") {
          return Response.json({ items, next: 0 });
        }
        return Response.json(
          u.pathname.endsWith("history.json")
            ? { code: 1, data: { summary: [], next: -1 } }
            : { items: [], next: 0 },
        );
      },
    });

  // Sentinel-only Body Charge (e.g. pre-pairing model curve): body_charge is fetched_empty, recovery_time_hours is unsupported.
  const sentinelBatches = [];
  for await (const batch of makeChargeSource([
    {
      timestamp: Date.parse("2026-09-03T00:00:00.000Z"),
      value: {
        startTime: Date.parse("2026-09-03T00:00:00.000Z"),
        samples: [{ s: 0, physical: 80, mental: 80, total: 255 }],
      },
    },
  ]).fetch({ cursors: [] })) {
    sentinelBatches.push(batch);
  }
  const sentinelCharge = sentinelBatches.find((b) => b.cursor.sourceScope === "extended:charge");
  expect(sentinelCharge?.coverage.map((c) => [c.metricKey, c.state])).toEqual([
    ["recovery_time_hours", "not_fetched"],
    ["body_charge", "fetched_empty"],
  ]);
  expect(sentinelCharge?.metrics).toEqual([
    {
      metricKey: "recovery_time_hours",
      observedAt: "2026-08-05T00:00:00.000Z",
      unit: "h",
      value: { state: "missing", reason: "unsupported" },
    },
  ]);

  // Mixed Charge batch: observed recoveryTime (with explicit unit "h") + Body Charge samples.
  const batches = [];
  for await (const batch of makeChargeSource([
    {
      timestamp: Date.parse("2026-09-02T00:00:00.000Z"),
      value: { recoveryTime: 18, unit: "h" },
    },
    {
      timestamp: Date.parse("2026-09-03T00:00:00.000Z"),
      value: {
        deviceId: "private-device-id",
        startTime: Date.parse("2026-09-03T00:00:00.000Z"),
        timeZone: "1440,Europe/Berlin",
        samples: [
          { s: 0, physical: 80, mental: 80, total: 255 },
          { s: 60_000, physical: 74, mental: 74, total: 74 },
        ],
      },
    },
  ]).fetch({ cursors: [] })) {
    batches.push(batch);
  }
  const charge = batches.find((b) => b.cursor.sourceScope === "extended:charge");
  expect(charge?.coverage.map((c) => [c.metricKey, c.state])).toEqual([
    ["recovery_time_hours", "fetched_present"],
    ["body_charge", "fetched_present"],
  ]);
  expect(charge?.metrics).toEqual([
    {
      metricKey: "recovery_time_hours",
      observedAt: "2026-09-02T00:00:00.000Z",
      unit: "h",
      value: { state: "observed", value: 18 },
      rawRecordIndex: 0,
    },
    {
      metricKey: "body_charge",
      observedAt: "2026-09-03T00:01:00.000Z",
      unit: "score",
      value: { state: "observed", value: 74 },
      rawRecordIndex: 0,
    },
  ]);
  expect(charge?.rawRecords).toHaveLength(1);
  expect(charge?.rawRecords[0]?.payloadJson).not.toContain("private-device-id");
  expect(charge?.rawRecords[0]?.payloadJson).not.toContain("samples");

  // Unverified recovery-time unit still fails closed.
  await expect(async () => {
    for await (const _ of makeChargeSource([
      { timestamp: Date.parse("2026-09-02T00:00:00.000Z"), value: { recoveryTime: 18 } },
    ]).fetch({ cursors: [] })) {
    }
  }).toThrow("Recovery-time unit is unverified");

  // Out-of-bounds Body Charge total or offset fails closed.
  await expect(async () => {
    for await (const _ of makeChargeSource([
      {
        timestamp: Date.parse("2026-09-02T00:00:00.000Z"),
        value: {
          startTime: Date.parse("2026-09-02T00:00:00.000Z"),
          samples: [{ s: 0, total: 101 }],
        },
      },
    ]).fetch({ cursors: [] })) {
    }
  }).toThrow("Metric value is invalid");
  await expect(async () => {
    for await (const _ of makeChargeSource([
      {
        timestamp: Date.parse("2026-09-02T00:00:00.000Z"),
        value: {
          startTime: Date.parse("2026-09-02T00:00:00.000Z"),
          samples: [{ s: -60_000, total: 70 }],
        },
      },
    ]).fetch({ cursors: [] })) {
    }
  }).toThrow("Metric value is invalid");

  // Unknown Charge shape (neither recoveryTime nor Body Charge samples) still fails closed.
  await expect(async () => {
    for await (const _ of makeChargeSource([
      { timestamp: Date.parse("2026-09-02T00:00:00.000Z"), value: { somethingElse: 1 } },
    ]).fetch({ cursors: [] })) {
    }
  }).toThrow("no recognized measurements");
});

test("bisects oversized multi-day Charge/real_data backfill chunks cleanly, advances progress, and fails closed on oversized single-day responses", async () => {
  using db = new Database(":memory:");
  applyMigrations(db);
  const completedChargeWindows: [number, number][] = [];
  let chargeRequests = 0;
  const makeBackfillSource = () =>
    new ZeppExtendedSource(credentials, {
      now,
      backfillFrom: "2026-06-15",
      backfillChunkDays: 90,
      fetch: async (request) => {
        const u = new URL(request.url);
        if (u.searchParams.get("eventType") === "Charge") {
          chargeRequests += 1;
          const from = Number(u.searchParams.get("from"));
          const to = Number(u.searchParams.get("to"));
          const spanDays = (to - from) / 86_400_000;
          if (spanDays > 45) {
            return new Response("{}", {
              headers: { "content-length": String(17 * 1024 * 1024) },
            });
          }
          completedChargeWindows.push([from, to]);
          const dayStart = Math.floor(to / 86_400_000) * 86_400_000;
          return Response.json({
            items: [
              {
                eventType: "Charge",
                subType: "real_data",
                timestamp: dayStart,
                value: {
                  startTime: dayStart,
                  timeZone: "1440,Europe/Berlin",
                  samples: [{ s: 0, physical: 80, mental: 80, total: 77 }],
                },
              },
            ],
            next: 0,
          });
        }
        return Response.json(
          u.pathname.endsWith("history.json")
            ? { code: 1, data: { summary: [], next: -1 } }
            : { items: [], next: 0 },
        );
      },
    });

  await syncInto(db, makeBackfillSource(), "backfill-charge-1");
  // The 81-day chunk exceeded 16 MiB and split into exact contiguous sub-windows covering the full chunk.
  expect(completedChargeWindows).toHaveLength(2);
  const [first, second] = completedChargeWindows;
  expect(first).toBeDefined();
  expect(second).toBeDefined();
  expect(first?.[0]).toBe(Date.parse("2026-06-15T00:00:00.000Z"));
  expect((first?.[1] ?? 0) + 1).toBe(second?.[0] ?? -1);
  expect(second?.[1]).toBe(Date.parse("2026-09-04T12:00:00.000Z"));

  const query = new SqliteHealthQuery(db);
  expect(
    query.metricSeries({
      metricKey: "body_charge",
      startAt: "2026-06-01T00:00:00.000Z",
      endAt: "2026-09-05T00:00:00.000Z",
      limit: 10,
    }),
  ).toHaveLength(2);
  expect(
    query.coverage({
      metricKey: "body_charge",
      startAt: "2026-06-01T00:00:00.000Z",
      endAt: "2026-09-05T00:00:00.000Z",
      limit: 10,
    }),
  ).toEqual([
    {
      metricKey: "body_charge",
      sourceScope: "extended:charge",
      startAt: "2026-06-15T00:00:00.000Z",
      endAt: "2026-09-04T12:00:00.000Z",
      state: "fetched_present",
    },
  ]);
  expect(
    query.coverage({
      metricKey: "recovery_time_hours",
      startAt: "2026-06-01T00:00:00.000Z",
      endAt: "2026-09-05T00:00:00.000Z",
      limit: 10,
    }),
  ).toEqual([
    {
      metricKey: "recovery_time_hours",
      sourceScope: "extended:charge",
      startAt: "2026-06-15T00:00:00.000Z",
      endAt: "2026-09-04T12:00:00.000Z",
      state: "not_fetched",
    },
  ]);

  // Repeating backfill over the same range makes zero Charge requests because progress advanced.
  const requestsBeforeRepeat = chargeRequests;
  await syncInto(db, makeBackfillSource(), "backfill-charge-2");
  expect(chargeRequests).toBe(requestsBeforeRepeat);

  // Single-day oversized response still fails closed with typed response_too_large code.
  const singleDayOversized = new ZeppExtendedSource(credentials, {
    now,
    backfillFrom: "2026-09-04",
    backfillChunkDays: 1,
    includeWorkouts: false,
    fetch: async (request) => {
      const u = new URL(request.url);
      if (u.searchParams.get("eventType") === "Charge") {
        return new Response("{}", {
          headers: { "content-length": String(17 * 1024 * 1024) },
        });
      }
      return Response.json({ items: [], next: 0 });
    },
  });
  let caught: unknown;
  try {
    for await (const _ of singleDayOversized.fetch({ cursors: [] })) {
    }
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ZeppSyncError);
  expect((caught as ZeppSyncError).code).toBe("response_too_large");
});

test("bisects non-midnight two-day statistic windows on both positive next and oversized responses", async () => {
  const nonMidnightNow = () => new Date("2026-09-04T06:00:00.000Z");
  const loadDays: [string, string][] = [];
  const vo2Days: [string, string][] = [];
  const source = new ZeppExtendedSource(credentials, {
    now: nonMidnightNow,
    backfillFrom: "2026-09-03",
    backfillChunkDays: 1,
    includeWorkouts: false,
    fetch: async (request) => {
      const u = new URL(request.url);
      const startDay = u.searchParams.get("startDay") ?? "";
      const endDay = u.searchParams.get("endDay") ?? "";
      if (u.pathname.endsWith("SPORT_LOAD")) {
        loadDays.push([startDay, endDay]);
        if (startDay !== endDay) {
          return Response.json({ items: [], next: 1 });
        }
        return Response.json({
          items: [{ dayId: startDay, currnetDayTrainLoad: startDay === "2026-09-03" ? 42 : 55 }],
          next: 0,
        });
      }
      if (u.pathname.endsWith("VO2_MAX")) {
        vo2Days.push([startDay, endDay]);
        if (startDay !== endDay) {
          return new Response("{}", {
            headers: { "content-length": String(17 * 1024 * 1024) },
          });
        }
        return Response.json({
          items: [{ dayId: startDay, vo2_max_run: startDay === "2026-09-03" ? 50 : 51 }],
          next: 0,
        });
      }
      return Response.json({ items: [], next: 0 });
    },
  });

  // 1-day chunk ending at 2026-09-04T06:00Z starts at 2026-09-03T06:00Z (exact 24h across 2 calendar days).
  const batches = [];
  for await (const batch of source.fetch({ cursors: [] })) batches.push(batch);
  expect(loadDays).toEqual([
    ["2026-09-03", "2026-09-04"],
    ["2026-09-03", "2026-09-03"],
    ["2026-09-04", "2026-09-04"],
    ["2026-09-03", "2026-09-03"],
  ]);
  expect(vo2Days).toEqual([
    ["2026-09-03", "2026-09-04"],
    ["2026-09-03", "2026-09-03"],
    ["2026-09-04", "2026-09-04"],
    ["2026-09-03", "2026-09-03"],
  ]);
  const trainingValues = batches
    .filter((b) => b.coverageScope === "extended:training")
    .flatMap((b) => b.metrics)
    .map((m) => [m.observedAt, m.value]);
  expect(trainingValues).toContainEqual([
    "2026-09-03T00:00:00.000Z",
    { state: "observed", value: 42 },
  ]);
  expect(trainingValues).toContainEqual([
    "2026-09-04T00:00:00.000Z",
    { state: "observed", value: 55 },
  ]);
  const vo2Values = batches
    .filter((b) => b.coverageScope === "extended:vo2")
    .flatMap((b) => b.metrics)
    .map((m) => [m.observedAt, m.value]);
  expect(vo2Values).toContainEqual(["2026-09-03T00:00:00.000Z", { state: "observed", value: 50 }]);
  expect(vo2Values).toContainEqual(["2026-09-04T00:00:00.000Z", { state: "observed", value: 51 }]);
});
