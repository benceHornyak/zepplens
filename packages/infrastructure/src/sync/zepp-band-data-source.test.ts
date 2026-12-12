import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { SyncHealthData } from "@zepplens/application";
import { applyMigrations } from "../database/migrations";
import { SqliteHealthQuery } from "../database/sqlite-health-query";
import { SqliteSyncRepository } from "../database/sqlite-sync-repository";
import { ZeppBandDataSource } from "./zepp-band-data-source";

describe("ZeppBandDataSource", () => {
  test("fetches a bounded regional daily summary and normalizes only established fields", async () => {
    const requests: Request[] = [];
    const summary = btoa(
      JSON.stringify({
        slp: { dp: 60, ed: 1_767_225_600, lt: 120, st: 1_767_214_800, wk: 10 },
        stp: { cal: 22, dis: 1_234, ttl: 2_345 },
      }),
    );
    const source = new ZeppBandDataSource(
      {
        accountId: "123456",
        regionOrigin: "https://api-mifit-de2.zepp.com",
        token: "test-token",
      },
      {
        fetch: async (request) => {
          requests.push(request);
          const url = new URL(request.url);
          return Response.json({
            data: calendarDates(
              url.searchParams.get("from_date") ?? "",
              url.searchParams.get("to_date") ?? "",
            ).map((date) => ({
              date_time: date,
              summary: date === "2026-01-01" ? summary : btoa("{}"),
            })),
          });
        },
        now: () => new Date("2026-01-02T12:00:00.000Z"),
        timeZone: "Europe/Budapest",
      },
    );

    const batches = [];
    for await (const batch of source.fetch({ cursors: [] })) batches.push(batch);

    expect(requests).toHaveLength(30);
    const url = new URL(requests[0]?.url ?? "");
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://api-mifit-de2.zepp.com/v1/data/band_data.json",
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      byteLength: "8",
      device_type: "0",
      from_date: "2025-12-04",
      query_type: "detail",
      to_date: "2025-12-04",
      userid: "123456",
    });
    expect(requests[0]?.headers.get("apptoken")).toBe("test-token");
    expect(requests[0]?.headers.get("appname")).toBe("com.huami.midong");
    expect(requests[0]?.headers.get("appplatform")).toBe("ios_phone");
    expect(batches).toHaveLength(30);
    expect(batches.at(-1)?.cursor.value).toBe("2026-01-02");
    expect(batches.flatMap(({ metrics }) => metrics)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ metricKey: "steps", value: { state: "observed", value: 2_345 } }),
        expect.objectContaining({
          metricKey: "distance_meters",
          value: { state: "observed", value: 1_234 },
        }),
        expect.objectContaining({
          metricKey: "active_calories_kcal",
          value: { state: "observed", value: 22 },
        }),
        expect.objectContaining({
          metricKey: "sleep_deep_minutes",
          observedAt: "2025-12-31T23:00:00.000Z",
          value: { state: "observed", value: 60 },
        }),
      ]),
    );
    expect(
      batches
        .flatMap(({ coverage }) => coverage)
        .find(
          ({ metricKey, startAt }) =>
            metricKey === "steps" && startAt === "2025-12-31T23:00:00.000Z",
        )?.state,
    ).toBe("fetched_present");
    expect(batches.flatMap(({ rawRecords }) => rawRecords)[0]?.payloadJson).not.toContain(
      "test-token",
    );
  });

  test("uses a seven-day overlap from the stored cursor and fails closed on redirects or oversized bodies", async () => {
    const urls: string[] = [];
    const source = new ZeppBandDataSource(
      {
        accountId: "123456",
        regionOrigin: "https://api-mifit-de2.zepp.com",
        token: "test-token",
      },
      {
        fetch: async (request) => {
          urls.push(request.url);
          const url = new URL(request.url);
          return Response.json({
            data: calendarDates(
              url.searchParams.get("from_date") ?? "",
              url.searchParams.get("to_date") ?? "",
            ).map((date) => ({ date_time: date, summary: "{}" })),
          });
        },
        now: () => new Date("2026-01-31T12:00:00.000Z"),
        timeZone: "UTC",
      },
    );
    for await (const _batch of source.fetch({
      cursors: [
        { endpoint: "/v1/data/band_data.json", sourceScope: "daily:UTC", value: "2026-01-20" },
      ],
    })) {
      // consume
    }
    expect(new URL(urls[0] ?? "").searchParams.get("from_date")).toBe("2026-01-13");

    const redirected = new ZeppBandDataSource(
      { accountId: "123456", regionOrigin: "https://api-mifit-de2.zepp.com", token: "token" },
      {
        fetch: async () =>
          new Response(null, { headers: { location: "https://evil.example" }, status: 302 }),
      },
    );
    await expect(collect(redirected)).rejects.toThrow("redirect");

    const oversized = new ZeppBandDataSource(
      { accountId: "123456", regionOrigin: "https://api-mifit-de2.zepp.com", token: "token" },
      { fetch: async () => new Response("x", { headers: { "content-length": "20000000" } }) },
    );
    await expect(collect(oversized)).rejects.toThrow("large");
  });

  test("reports a safe HTTP status class without leaking response or credential data", async () => {
    for (const [status, expected] of [
      [429, "rate limit"],
      [503, "HTTP 503"],
    ] as const) {
      const source = new ZeppBandDataSource(
        {
          accountId: "123456",
          regionOrigin: "https://api-mifit-de2.zepp.com",
          token: "private-test-token",
        },
        { fetch: async () => new Response("private fixture body", { status }) },
      );

      try {
        await collect(source);
        throw new Error("expected sync failure");
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toContain(expected);
        expect((error as Error).message).not.toContain("private-test-token");
        expect((error as Error).message).not.toContain("private fixture body");
      }
    }
  });

  test("records an empty one-day response honestly and rejects duplicate or out-of-range dates", async () => {
    const sourceFor = (data: unknown[]) =>
      new ZeppBandDataSource(
        {
          accountId: "123456",
          regionOrigin: "https://api-mifit-de2.zepp.com",
          token: "test-token",
        },
        {
          fetch: async () => Response.json({ data }),
          now: () => new Date("2026-01-02T12:00:00.000Z"),
          timeZone: "UTC",
        },
      );
    const validDay = { date_time: "2025-12-04", summary: "{}" };
    const emptyBatches = await batchesFrom(sourceFor([]));
    expect(emptyBatches[0]?.cursor.value).toBe("2025-12-04");
    expect(emptyBatches[0]?.rawRecords).toEqual([]);
    expect(emptyBatches[0]?.coverage.every(({ state }) => state === "fetched_empty")).toBe(true);
    await expect(collect(sourceFor([validDay, validDay]))).rejects.toThrow("duplicate");
    await expect(collect(sourceFor([{ date_time: "2026-02-01", summary: "{}" }]))).rejects.toThrow(
      "out-of-range",
    );
  });

  test("settles after cancellation even when the fetch implementation ignores its signal", async () => {
    const controller = new AbortController();
    const source = new ZeppBandDataSource(
      {
        accountId: "123456",
        regionOrigin: "https://api-mifit-de2.zepp.com",
        token: "test-token",
      },
      { fetch: () => new Promise<Response>(() => {}) },
    );
    const result = collect(source, controller.signal).then(
      () => "success",
      (error: unknown) => (error instanceof DOMException ? error.name : "unexpected"),
    );

    controller.abort();

    expect(await Promise.race([result, Bun.sleep(25).then(() => "hung")])).toBe("AbortError");
  });
});

describe("ZeppBandDataSource normalization honesty", () => {
  const target = "2026-01-01";

  test("keeps a real zero observed and present", async () => {
    const batch = await batchFor({ date_time: target, summary: summaryOf({ stp: zeroSteps }) });
    expect(pointsFor(batch, "steps")).toEqual([
      { metricKey: "steps", observedAt: "2025-12-31T23:00:00.000Z", value: observedZero },
    ]);
    expect(pointsFor(batch, "distance_meters")[0]?.value).toEqual(observedZero);
    expect(pointsFor(batch, "active_calories_kcal")[0]?.value).toEqual(observedZero);
    expect(coverageFor(batch, "steps")).toEqual(["fetched_present"]);
  });

  test("records a returned day without slp as not provided, unlike a day with no record", async () => {
    const noSleep = await batchFor({
      date_time: target,
      summary: summaryOf({ stp: { cal: 22, dis: 1_234, ttl: 2_345 } }),
    });
    expect(pointsFor(noSleep, "steps")[0]?.value).toEqual({ state: "observed", value: 2_345 });
    for (const key of sleepKeys) {
      expect(pointsFor(noSleep, key)).toEqual([
        { metricKey: key, observedAt: "2025-12-31T23:00:00.000Z", value: notProvided },
      ]);
      expect(coverageFor(noSleep, key)).toEqual(["fetched_empty"]);
    }
    expect(noSleep.metrics.find(({ metricKey }) => metricKey === "sleep_deep_minutes")?.unit).toBe(
      "min",
    );

    const noSteps = await batchFor({ date_time: target, summary: summaryOf({ slp: sleep }) });
    for (const key of ["steps", "distance_meters", "active_calories_kcal"]) {
      expect(pointsFor(noSteps, key).map(({ value }) => value)).toEqual([notProvided]);
      expect(coverageFor(noSteps, key)).toEqual(["fetched_empty"]);
    }
    expect(pointsFor(noSteps, "sleep_total_minutes")[0]?.value).toEqual({
      state: "observed",
      value: 180,
    });

    const noRecord = await batchFor(undefined);
    expect(noRecord.metrics).toEqual([]);
    expect(coverageFor(noRecord, "sleep_total_minutes")).toEqual(["fetched_empty"]);
  });

  test("records a missing field inside a present block as not provided", async () => {
    const batch = await batchFor({
      date_time: target,
      summary: summaryOf({ slp: { lt: 120, wk: null }, stp: { dis: 1_234, ttl: 2_345 } }),
    });
    expect(pointsFor(batch, "sleep_deep_minutes").map(({ value }) => value)).toEqual([notProvided]);
    expect(pointsFor(batch, "sleep_awake_minutes").map(({ value }) => value)).toEqual([
      notProvided,
    ]);
    expect(pointsFor(batch, "sleep_total_minutes").map(({ value }) => value)).toEqual([
      notProvided,
    ]);
    expect(pointsFor(batch, "sleep_light_minutes")[0]?.value).toEqual({
      state: "observed",
      value: 120,
    });
    expect(pointsFor(batch, "active_calories_kcal").map(({ value }) => value)).toEqual([
      notProvided,
    ]);
    expect(coverageFor(batch, "sleep_light_minutes")).toEqual(["fetched_present"]);
    expect(coverageFor(batch, "sleep_total_minutes")).toEqual(["fetched_empty"]);
  });

  test("records invalid values as source gaps without storing the invalid number", async () => {
    const batch = await batchFor({
      date_time: target,
      summary: summaryOf({
        slp: { dp: -5, lt: 120, wk: "10" },
        stp: { cal: 0, dis: 1_234, ttl: -1 },
      }),
    });
    expect(pointsFor(batch, "steps")).toEqual([
      { metricKey: "steps", observedAt: "2025-12-31T23:00:00.000Z", value: sourceGap },
    ]);
    expect(coverageFor(batch, "steps")).toEqual(["fetched_empty"]);
    expect(pointsFor(batch, "distance_meters")[0]?.value).toEqual({
      state: "observed",
      value: 1_234,
    });
    expect(pointsFor(batch, "active_calories_kcal")[0]?.value).toEqual(observedZero);
    expect(pointsFor(batch, "sleep_deep_minutes").map(({ value }) => value)).toEqual([sourceGap]);
    expect(pointsFor(batch, "sleep_awake_minutes").map(({ value }) => value)).toEqual([sourceGap]);
    expect(pointsFor(batch, "sleep_total_minutes").map(({ value }) => value)).toEqual([sourceGap]);
    expect(pointsFor(batch, "sleep_light_minutes")[0]?.value).toEqual({
      state: "observed",
      value: 120,
    });
    expect(
      batch.metrics.filter(({ value }) => value.state === "observed" && Number(value.value) < 0),
    ).toEqual([]);

    const badBlock = await batchFor({
      date_time: target,
      summary: summaryOf({ slp: "corrupt", stp: { cal: 1, dis: 2, ttl: 3 } }),
    });
    for (const key of sleepKeys) {
      expect(pointsFor(badBlock, key).map(({ value }) => value)).toEqual([sourceGap]);
    }
  });

  test("writes heart-rate coverage for a requested day the source did not return", async () => {
    const batch = await batchFor(undefined);
    expect(batch.metrics).toEqual([]);
    expect(batch.coverage.filter(({ metricKey }) => metricKey === "heart_rate")).toEqual([
      {
        endAt: "2026-01-01T23:00:00.000Z",
        metricKey: "heart_rate",
        startAt: "2025-12-31T23:00:00.000Z",
        state: "fetched_empty",
      },
    ]);
    expect(batch.coverage).toHaveLength(8);
  });

  test("places heart-rate coverage for a missing day on a neighbouring source offset of the run", async () => {
    const batches = await batchesFrom(
      new ZeppBandDataSource(
        { accountId: "123456", regionOrigin: "https://api-mifit-de2.zepp.com", token: "t" },
        {
          fetch: async (request) => {
            const date = new URL(request.url).searchParams.get("from_date");
            if (date === "2025-12-31" || date === "2025-12-04") return Response.json({ data: [] });
            return Response.json({
              data: [{ date_time: date, summary: summaryOf({ stp: zeroSteps, tz: "7200" }) }],
            });
          },
          now: () => new Date("2026-01-02T12:00:00.000Z"),
          timeZone: "UTC",
        },
      ),
    );
    expect(batches.map(({ cursor }) => cursor.value)).toEqual(
      calendarDates("2025-12-04", "2026-01-02"),
    );
    const heart = batches
      .flatMap(({ coverage }) => coverage)
      .filter(({ metricKey }) => metricKey === "heart_rate");
    expect(heart).toHaveLength(30);
    // The first requested day precedes any record, so it takes the next record's offset.
    expect(heart[0]).toEqual({
      endAt: "2025-12-04T22:00:00.000Z",
      metricKey: "heart_rate",
      startAt: "2025-12-03T22:00:00.000Z",
      state: "fetched_empty",
    });
    expect(heart.slice(-4)).toEqual([
      expect.objectContaining({ endAt: "2025-12-30T22:00:00.000Z" }),
      {
        endAt: "2025-12-31T22:00:00.000Z",
        metricKey: "heart_rate",
        startAt: "2025-12-30T22:00:00.000Z",
        state: "fetched_empty",
      },
      expect.objectContaining({ startAt: "2025-12-31T22:00:00.000Z" }),
      expect.objectContaining({ startAt: "2026-01-01T22:00:00.000Z" }),
    ]);
  });

  test("writes heart-rate coverage for a returned day without data_hr", async () => {
    const withTz = await batchFor({
      date_time: target,
      summary: summaryOf({ stp: zeroSteps, tz: "-18000" }),
    });
    expect(withTz.coverage.filter(({ metricKey }) => metricKey === "heart_rate")).toEqual([
      {
        endAt: "2026-01-02T05:00:00.000Z",
        metricKey: "heart_rate",
        startAt: "2026-01-01T05:00:00.000Z",
        state: "fetched_empty",
      },
    ]);
    const withoutTz = await batchFor({
      data_hr: "",
      date_time: target,
      summary: summaryOf({ stp: zeroSteps, tz: "bogus" }),
    });
    expect(withoutTz.coverage.filter(({ metricKey }) => metricKey === "heart_rate")).toEqual([
      {
        endAt: "2026-01-01T23:00:00.000Z",
        metricKey: "heart_rate",
        startAt: "2025-12-31T23:00:00.000Z",
        state: "fetched_empty",
      },
    ]);
    expect(withoutTz.metrics.some(({ metricKey }) => metricKey === "heart_rate")).toBe(false);
  });
});

describe("ZeppBandDataSource heart-rate coverage across syncs", () => {
  const firstSync = "2026-01-02T12:00:00.000Z";
  // The second sync starts at the stored cursor minus seven days: 2025-12-26.
  const secondSync = "2026-01-04T12:00:00.000Z";

  test("a re-sync without the day's samples keeps them and their present coverage", async () => {
    using database = archive();
    await syncRun(database, firstSync, heartDay);
    await syncRun(database, secondSync, (date) => {
      if (date === "2025-12-28") return undefined;
      if (date === "2025-12-29") return { ...heartDay(date), data_hr: "" };
      return heartDay(date);
    });
    const rows = heartCoverage(database);
    expect(rows).toHaveLength(32);
    expect(rows.every(({ state }) => state === "fetched_present")).toBe(true);
    expect(rows.filter(({ startAt }) => startAt.startsWith("2025-12-2"))).toEqual(
      expect.arrayContaining([
        sourceDay("2025-12-28", "fetched_present"),
        sourceDay("2025-12-29", "fetched_present"),
      ]),
    );
    expect(heartSamples(database)).toBe(32);
  });

  test("a day that is empty in both syncs keeps one window wherever it falls in the run", async () => {
    using database = archive();
    const record = (date: string) => (date === "2025-12-26" ? undefined : heartDay(date));
    await syncRun(database, firstSync, record);
    // 2025-12-26 is now the first requested day, with no earlier record in the run.
    await syncRun(database, secondSync, record);
    const rows = heartCoverage(database);
    expect(rows).toHaveLength(32);
    expect(rows.filter(({ startAt }) => startAt.startsWith("2025-12-25"))).toEqual([
      sourceDay("2025-12-26", "fetched_empty"),
    ]);
    expectNoOverlap(rows);
  });

  test("windows placed before any source offset was known are replaced once one is", async () => {
    using database = archive();
    await syncRun(database, firstSync, (date) =>
      date === "2025-12-30"
        ? undefined
        : { date_time: date, summary: summaryOf({ stp: zeroSteps }) },
    );
    expect(heartCoverage(database)).toHaveLength(30);
    expect(heartCoverage(database).every(({ startAt }) => startAt.endsWith("T00:00:00.000Z"))).toBe(
      true,
    );
    await syncRun(database, secondSync, (date) =>
      date === "2025-12-30" ? undefined : heartDay(date),
    );
    expect(
      heartCoverage(database).filter(({ endAt }) => endAt > "2025-12-24T00:00:00.000Z"),
    ).toEqual([
      syncDay("2025-12-24"),
      syncDay("2025-12-25"),
      ...calendarDates("2025-12-26", "2026-01-04").map((date) =>
        sourceDay(date, date === "2025-12-30" ? "fetched_empty" : "fetched_present"),
      ),
    ]);
  });

  /** A band day recorded at UTC+2 with one heart sample at source-local 10:00. */
  function heartDay(date: string): Record<string, unknown> {
    const bytes = new Uint8Array(1_440).fill(255);
    bytes[600] = 70;
    return {
      data_hr: Buffer.from(bytes).toString("base64"),
      date_time: date,
      summary: summaryOf({ stp: zeroSteps, tz: "7200" }),
    };
  }

  function sourceDay(date: string, state: string) {
    const start = Date.parse(`${date}T00:00:00.000Z`) - 7_200_000;
    return {
      endAt: new Date(start + 86_400_000).toISOString(),
      startAt: new Date(start).toISOString(),
      state,
    };
  }

  function syncDay(date: string) {
    const start = Date.parse(`${date}T00:00:00.000Z`);
    return {
      endAt: new Date(start + 86_400_000).toISOString(),
      startAt: new Date(start).toISOString(),
      state: "fetched_empty",
    };
  }

  function archive(): Database {
    const database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    return database;
  }

  async function syncRun(
    database: Database,
    now: string,
    record: (date: string) => Record<string, unknown> | undefined,
  ): Promise<void> {
    const source = new ZeppBandDataSource(
      { accountId: "123456", regionOrigin: "https://api-mifit-de2.zepp.com", token: "t" },
      {
        fetch: async (request) => {
          const date = new URL(request.url).searchParams.get("from_date") ?? "";
          const day = record(date);
          return Response.json({ data: day ? [day] : [] });
        },
        now: () => new Date(now),
        timeZone: "UTC",
      },
    );
    await new SyncHealthData(source, new SqliteSyncRepository(database), {
      now: () => new Date(now),
    }).execute();
  }

  function heartCoverage(database: Database) {
    return database
      .query<{ endAt: string; startAt: string; state: string }, []>(
        `SELECT start_at AS startAt, end_at AS endAt, state FROM coverage_intervals
         WHERE metric_key = 'heart_rate' ORDER BY start_at, end_at`,
      )
      .all();
  }

  function heartSamples(database: Database): number {
    return (
      database
        .query<{ count: number }, []>(
          "SELECT count(*) AS count FROM metric_points WHERE metric_key = 'heart_rate'",
        )
        .get()?.count ?? 0
    );
  }

  function expectNoOverlap(rows: readonly { endAt: string; startAt: string }[]): void {
    for (const [index, row] of rows.entries()) {
      const next = rows[index + 1];
      if (next) expect(next.startAt >= row.endAt).toBe(true);
    }
  }
});

describe("ZeppBandDataSource historical backfill", () => {
  test("walks backward day-by-day, records failed days without advancing cursor, resumes cleanly, and keeps forward cursor intact", async () => {
    using db = new Database(":memory:");
    applyMigrations(db);
    const repo = new SqliteSyncRepository(db);
    const now = () => new Date("2026-01-05T12:00:00.000Z");
    const credentials = {
      accountId: "123456",
      regionOrigin: "https://api-mifit-de2.zepp.com",
      token: "test-token",
    };
    const run = async (source: ZeppBandDataSource, runId: string) => {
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

    // Seed a forward cursor at 2026-01-05.
    await repo.beginRun("seed-forward", now().toISOString());
    await repo.commitBatch("seed-forward", {
      coverage: [],
      cursor: {
        endpoint: "/v1/data/band_data.json",
        sourceScope: "daily:UTC",
        value: "2026-01-05",
      },
      metrics: [],
      rawRecords: [],
    });
    await repo.finishRun("seed-forward", "succeeded", now().toISOString());

    const fetchedFirst: string[] = [];
    const makeFetch = (log: string[], failDate?: string) => async (request: Request) => {
      const date = new URL(request.url).searchParams.get("from_date") ?? "";
      log.push(date);
      if (date === failDate) return new Response("error", { status: 503 });
      // Pre-history empty day before 2026-01-02.
      if (date < "2026-01-02") return Response.json({ data: [] });
      return Response.json({
        data: [
          {
            date_time: date,
            summary: summaryOf({ stp: { cal: 100, dis: 1000, ttl: 2000 }, tz: 0 }),
          },
        ],
      });
    };

    await expect(
      run(
        new ZeppBandDataSource(credentials, {
          backfillFrom: "2026-01-01",
          fetch: makeFetch(fetchedFirst, "2026-01-03"),
          now,
          timeZone: "UTC",
        }),
        "backfill-1",
      ),
    ).rejects.toThrow("unavailable");
    expect(fetchedFirst).toEqual(["2026-01-05", "2026-01-04", "2026-01-03"]);

    const query = new SqliteHealthQuery(db);
    // Failed day recorded under canonical 'daily:UTC' scope; backfill cursor stopped at 2026-01-04.
    const failedRows = query
      .coverage({
        startAt: "2026-01-01T00:00:00.000Z",
        endAt: "2026-01-06T00:00:00.000Z",
        metricKey: "steps",
        limit: 20,
      })
      .filter((c) => c.state === "failed");
    expect(failedRows).toHaveLength(1);
    expect(failedRows[0]?.sourceScope).toBe("daily:UTC");
    expect(failedRows[0]?.startAt).toBe("2026-01-03T00:00:00.000Z");

    // Forward cursor stayed at 2026-01-05.
    const cursorsMid = await repo.loadCursors();
    expect(cursorsMid.find((c) => c.sourceScope === "daily:UTC")?.value).toBe("2026-01-05");
    expect(cursorsMid.find((c) => c.sourceScope === "backfill:daily:UTC")?.value).toBe(
      "2026-01-04",
    );

    // Resume from 2026-01-03 down to 2026-01-01 (pre-history empty day).
    const fetchedResume: string[] = [];
    await run(
      new ZeppBandDataSource(credentials, {
        backfillFrom: "2026-01-01",
        fetch: makeFetch(fetchedResume),
        now,
        timeZone: "UTC",
      }),
      "backfill-2",
    );
    expect(fetchedResume).toEqual(["2026-01-03", "2026-01-02", "2026-01-01"]);

    const stepCoverage = query.coverage({
      startAt: "2026-01-01T00:00:00.000Z",
      endAt: "2026-01-06T00:00:00.000Z",
      metricKey: "steps",
      limit: 20,
    });
    expect(stepCoverage.map((c) => [c.startAt.slice(0, 10), c.state, c.sourceScope])).toEqual([
      ["2026-01-01", "fetched_empty", "daily:UTC"],
      ["2026-01-02", "fetched_present", "daily:UTC"],
      ["2026-01-03", "fetched_present", "daily:UTC"],
      ["2026-01-04", "fetched_present", "daily:UTC"],
      ["2026-01-05", "fetched_present", "daily:UTC"],
    ]);

    // Forward cursor still untouched; repeating backfill makes zero requests.
    const fetchedRepeat: string[] = [];
    await run(
      new ZeppBandDataSource(credentials, {
        backfillFrom: "2026-01-01",
        fetch: makeFetch(fetchedRepeat),
        now,
        timeZone: "UTC",
      }),
      "backfill-3",
    );
    expect(fetchedRepeat).toEqual([]);
    expect((await repo.loadCursors()).find((c) => c.sourceScope === "daily:UTC")?.value).toBe(
      "2026-01-05",
    );
  });
});

const zeroSteps = { cal: 0, dis: 0, ttl: 0 };
const sleep = { dp: 60, lt: 120, wk: 10 };
const sleepKeys = [
  "sleep_deep_minutes",
  "sleep_light_minutes",
  "sleep_awake_minutes",
  "sleep_total_minutes",
];
const observedZero = { state: "observed", value: 0 };
const notProvided = { reason: "not_provided", state: "missing" };
const sourceGap = { reason: "source_gap", state: "missing" };

function summaryOf(summary: Record<string, unknown>): string {
  return JSON.stringify(summary);
}

/** Runs a first sync in Europe/Budapest and returns the batch for 2026-01-01. */
async function batchFor(record: Record<string, unknown> | undefined) {
  const source = new ZeppBandDataSource(
    { accountId: "123456", regionOrigin: "https://api-mifit-de2.zepp.com", token: "test-token" },
    {
      fetch: async (request) => {
        const date = new URL(request.url).searchParams.get("from_date");
        if (date !== "2026-01-01") {
          return Response.json({
            data: [{ date_time: date, summary: summaryOf({ stp: zeroSteps }) }],
          });
        }
        return Response.json({ data: record ? [record] : [] });
      },
      now: () => new Date("2026-01-02T12:00:00.000Z"),
      timeZone: "Europe/Budapest",
    },
  );
  const batch = (await batchesFrom(source)).find(({ cursor }) => cursor.value === "2026-01-01");
  if (!batch) throw new Error("expected a batch for the target day");
  return batch;
}

function pointsFor(
  batch: Awaited<ReturnType<typeof batchFor>>,
  metricKey: string,
): { metricKey: string; observedAt: string; value: unknown }[] {
  return batch.metrics
    .filter((metric) => metric.metricKey === metricKey)
    .map(({ observedAt, value }) => ({ metricKey, observedAt, value }));
}

function coverageFor(batch: Awaited<ReturnType<typeof batchFor>>, metricKey: string): string[] {
  return batch.coverage
    .filter((interval) => interval.metricKey === metricKey)
    .map(({ state }) => state);
}

async function collect(source: ZeppBandDataSource, signal?: AbortSignal): Promise<void> {
  for await (const _batch of source.fetch({ cursors: [], ...(signal ? { signal } : {}) })) {
    // consume
  }
}

async function batchesFrom(source: ZeppBandDataSource) {
  const batches = [];
  for await (const batch of source.fetch({ cursors: [] })) batches.push(batch);
  return batches;
}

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
