import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { SyncBatch } from "@zepplens/application";
import { applyMigrations } from "./migrations";
import { SqliteSyncRepository } from "./sqlite-sync-repository";

const validBatch: SyncBatch = {
  coverage: [
    {
      endAt: "2026-09-02T00:00:00.000Z",
      metricKey: "steps",
      startAt: "2026-09-01T00:00:00.000Z",
      state: "fetched_present",
    },
  ],
  cursor: { endpoint: "/steps", sourceScope: "daily", value: "next-2" },
  metrics: [
    {
      metricKey: "steps",
      observedAt: "2026-09-01T00:00:00.000Z",
      rawRecordIndex: 0,
      unit: "count",
      value: { state: "observed", value: 0 },
    },
    {
      metricKey: "resting_heart_rate",
      observedAt: "2026-09-01T00:00:00.000Z",
      rawRecordIndex: 0,
      unit: "bpm",
      value: { reason: "not_provided", state: "missing" },
    },
  ],
  rawRecords: [
    {
      endpoint: "/steps",
      fetchedAt: "2026-09-02T00:01:00.000Z",
      payloadJson: '{"steps":0}',
      sourceScope: "daily",
    },
  ],
};

describe("SqliteSyncRepository", () => {
  test("atomically stores raw provenance, honest metrics, coverage, and cursor", async () => {
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    const repository = new SqliteSyncRepository(database);
    await repository.beginRun("run-1", "2026-09-02T00:00:00.000Z");

    await repository.commitBatch("run-1", validBatch);
    await repository.commitBatch("run-1", validBatch);
    await repository.finishRun("run-1", "succeeded", "2026-09-02T00:02:00.000Z");

    expect(
      database.query<{ count: number }, []>("SELECT count(*) AS count FROM raw_records").get(),
    ).toEqual({ count: 1 });
    expect(
      database.query<{ count: number }, []>("SELECT count(*) AS count FROM metric_points").get(),
    ).toEqual({ count: 2 });
    expect(
      database
        .query<
          {
            missingReason: string | null;
            rawRecordId: number;
            state: string;
            valueReal: number | null;
          },
          []
        >(
          "SELECT state, missing_reason AS missingReason, value_real AS valueReal, raw_record_id AS rawRecordId FROM metric_points ORDER BY metric_key DESC",
        )
        .all(),
    ).toEqual([
      { missingReason: null, rawRecordId: 1, state: "observed", valueReal: 0 },
      {
        missingReason: "not_provided",
        rawRecordId: 1,
        state: "missing",
        valueReal: null,
      },
    ]);
    expect(await repository.loadCursors()).toEqual([validBatch.cursor]);
  });

  test("rolls back the entire batch before advancing its cursor when normalization is invalid", async () => {
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    const repository = new SqliteSyncRepository(database);
    await repository.beginRun("run-1", "2026-09-02T00:00:00.000Z");
    const firstMetric = validBatch.metrics.at(0);
    if (!firstMetric) throw new Error("Expected a metric fixture");
    const invalid: SyncBatch = {
      ...validBatch,
      cursor: { ...validBatch.cursor, value: "must-not-commit" },
      metrics: [{ ...firstMetric, rawRecordIndex: 4 }],
    };

    await expect(repository.commitBatch("run-1", invalid)).rejects.toThrow("raw record");
    expect(
      database.query<{ count: number }, []>("SELECT count(*) AS count FROM raw_records").get(),
    ).toEqual({ count: 0 });
    expect(await repository.loadCursors()).toEqual([]);
  });

  test("a missing marker never overwrites an observed point at the same identity", async () => {
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    const repository = new SqliteSyncRepository(database);
    await repository.beginRun("run-1", "2026-09-02T00:00:00.000Z");
    const commit = (value: SyncBatch["metrics"][number]["value"], payloadJson: string) =>
      repository.commitBatch("run-1", {
        ...validBatch,
        metrics: [
          {
            metricKey: "steps",
            observedAt: "2026-09-01T00:00:00.000Z",
            rawRecordIndex: 0,
            unit: "count",
            value,
          },
        ],
        rawRecords: [
          { ...validBatch.rawRecords[0], payloadJson } as SyncBatch["rawRecords"][number],
        ],
      });
    const stored = () =>
      database
        .query<
          {
            missingReason: string | null;
            rawRecordId: number;
            state: string;
            valueReal: number | null;
          },
          []
        >(
          "SELECT state, missing_reason AS missingReason, value_real AS valueReal, raw_record_id AS rawRecordId FROM metric_points",
        )
        .all();

    await commit({ reason: "not_provided", state: "missing" }, '{"n":1}');
    await commit({ reason: "source_gap", state: "missing" }, '{"n":2}');
    expect(stored()).toEqual([
      { missingReason: "source_gap", rawRecordId: 2, state: "missing", valueReal: null },
    ]);
    await commit({ state: "observed", value: 5 }, '{"n":3}');
    expect(stored()).toEqual([
      { missingReason: null, rawRecordId: 3, state: "observed", valueReal: 5 },
    ]);
    await commit({ reason: "unsupported", state: "missing" }, '{"n":4}');
    expect(stored()).toEqual([
      { missingReason: null, rawRecordId: 3, state: "observed", valueReal: 5 },
    ]);
    await commit({ state: "observed", value: 7 }, '{"n":5}');
    expect(stored()).toEqual([
      { missingReason: null, rawRecordId: 5, state: "observed", valueReal: 7 },
    ]);
  });
});

describe("SqliteSyncRepository coverage honesty", () => {
  // Source day 2026-09-01 at UTC+2, and the same calendar day in the UTC sync zone.
  const sourceDay = { endAt: "2026-09-01T22:00:00.000Z", startAt: "2026-08-31T22:00:00.000Z" };
  const syncDay = { endAt: "2026-09-02T00:00:00.000Z", startAt: "2026-09-01T00:00:00.000Z" };
  const scope = "daily:UTC";

  function open() {
    const database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    return { database, repository: new SqliteSyncRepository(database) };
  }

  function heartBatch(
    coverage: SyncBatch["coverage"],
    sampleTimes: readonly string[] = [],
    payloadJson = '{"day":1}',
  ): SyncBatch {
    return {
      coverage,
      cursor: { endpoint: "/band", sourceScope: scope, value: "2026-09-01" },
      metrics: sampleTimes.map((observedAt) => ({
        metricKey: "heart_rate",
        observedAt,
        rawRecordIndex: 0,
        unit: "bpm",
        value: { state: "observed" as const, value: 70 },
      })),
      rawRecords: sampleTimes.length
        ? [
            {
              endpoint: "/band",
              fetchedAt: "2026-09-02T00:00:00.000Z",
              payloadJson,
              sourceScope: scope,
            },
          ]
        : [],
    };
  }

  function coverageRows(database: Database, metricKey = "heart_rate") {
    return database
      .query<{ endAt: string; runId: string; startAt: string; state: string }, [string]>(
        `SELECT start_at AS startAt, end_at AS endAt, state, sync_run_id AS runId
         FROM coverage_intervals WHERE metric_key = ? ORDER BY start_at, end_at`,
      )
      .all(metricKey);
  }

  function heartSampleCount(database: Database): number {
    return (
      database
        .query<{ count: number }, []>(
          "SELECT count(*) AS count FROM metric_points WHERE metric_key = 'heart_rate'",
        )
        .get()?.count ?? 0
    );
  }

  test("a re-sync that returns nothing never downgrades a window that holds stored samples", async () => {
    const { database, repository } = open();
    using _database = database;
    await repository.beginRun("run-1", "2026-09-02T00:00:00.000Z");
    await repository.commitBatch(
      "run-1",
      heartBatch(
        [{ ...sourceDay, metricKey: "heart_rate", state: "fetched_present" }],
        ["2026-08-31T22:00:00.000Z", "2026-09-01T08:00:00.000Z"],
      ),
    );
    for (const [runId, state] of [
      ["run-2", "fetched_empty"],
      ["run-3", "not_fetched"],
      ["run-4", "failed"],
    ] as const) {
      await repository.beginRun(runId, "2026-09-03T00:00:00.000Z");
      await repository.commitBatch(
        runId,
        heartBatch([{ ...sourceDay, metricKey: "heart_rate", state }]),
      );
      // The fetch is recorded as this run's conclusion, but the stored samples stay and so
      // does the claim that the window holds data.
      expect(coverageRows(database)).toEqual([{ ...sourceDay, runId, state: "fetched_present" }]);
    }
    expect(heartSampleCount(database)).toBe(2);
  });

  test("an empty conclusion over any window that holds stored points is recorded as present", async () => {
    const { database, repository } = open();
    using _database = database;
    await repository.beginRun("run-1", "2026-09-02T00:00:00.000Z");
    await repository.commitBatch(
      "run-1",
      heartBatch(
        [{ ...sourceDay, metricKey: "heart_rate", state: "fetched_present" }],
        ["2026-09-01T08:00:00.000Z"],
      ),
    );
    await repository.beginRun("run-2", "2026-09-03T00:00:00.000Z");
    const later = { endAt: "2026-09-02T12:00:00.000Z", startAt: "2026-09-01T06:00:00.000Z" };
    const empty = { endAt: "2026-09-03T12:00:00.000Z", startAt: "2026-09-02T12:00:00.000Z" };
    await repository.commitBatch(
      "run-2",
      heartBatch([
        { ...later, metricKey: "heart_rate", state: "fetched_empty" },
        { ...empty, metricKey: "heart_rate", state: "fetched_empty" },
      ]),
    );
    expect(coverageRows(database)).toEqual([
      { ...sourceDay, runId: "run-1", state: "fetched_present" },
      { ...later, runId: "run-2", state: "fetched_present" },
      { ...empty, runId: "run-2", state: "fetched_empty" },
    ]);
  });

  test("points that later land inside an earlier empty conclusion upgrade it", async () => {
    const { database, repository } = open();
    using _database = database;
    await repository.beginRun("run-1", "2026-09-02T00:00:00.000Z");
    await repository.commitBatch(
      "run-1",
      heartBatch([{ ...sourceDay, metricKey: "heart_rate", state: "fetched_empty" }]),
    );
    const next = { endAt: "2026-09-02T21:00:00.000Z", startAt: "2026-09-01T21:00:00.000Z" };
    await repository.beginRun("run-2", "2026-09-03T00:00:00.000Z");
    await repository.commitBatch(
      "run-2",
      heartBatch(
        [{ ...next, metricKey: "heart_rate", state: "fetched_present" }],
        ["2026-09-01T21:30:00.000Z"],
      ),
    );
    expect(coverageRows(database)).toEqual([
      { ...sourceDay, runId: "run-1", state: "fetched_present" },
      { ...next, runId: "run-2", state: "fetched_present" },
    ]);
  });

  test("missing markers are not stored data, so their window stays fetched_empty", async () => {
    const { database, repository } = open();
    using _database = database;
    await repository.beginRun("run-1", "2026-09-02T00:00:00.000Z");
    await repository.commitBatch("run-1", {
      ...validBatch,
      coverage: [{ ...syncDay, metricKey: "resting_heart_rate", state: "fetched_empty" }],
    });
    expect(coverageRows(database, "resting_heart_rate")).toEqual([
      { ...syncDay, runId: "run-1", state: "fetched_empty" },
    ]);
  });

  test("an empty workouts conclusion over a stored workout is recorded as present", async () => {
    const { database, repository } = open();
    using _database = database;
    const window = { endAt: "2026-09-04T00:00:00.000Z", startAt: "2026-09-01T00:00:00.000Z" };
    const batch = (
      state: SyncBatch["coverage"][number]["state"],
      withWorkout: boolean,
    ): SyncBatch => ({
      coverage: [{ ...window, metricKey: "workouts", state }],
      cursor: { endpoint: "/workouts", sourceScope: "extended:workouts", value: window.endAt },
      metrics: [],
      rawRecords: [
        {
          endpoint: "/workouts",
          fetchedAt: window.endAt,
          payloadJson: withWorkout ? '{"w":1}' : '{"w":0}',
          sourceScope: "extended:workouts",
        },
      ],
      workouts: withWorkout
        ? [
            {
              ascentMeters: null,
              averageHeartRate: 120,
              caloriesKcal: 50,
              descentMeters: null,
              detailHeartRate: null,
              detailState: "fetched",
              distanceMeters: 1000,
              durationSeconds: 600,
              endedAt: "2026-09-03T12:10:00.000Z",
              id: "a".repeat(64),
              maximumHeartRate: null,
              rawRecordIndex: 0,
              sport: "1",
              startedAt: "2026-09-03T12:00:00.000Z",
            },
          ]
        : [],
    });
    await repository.beginRun("run-1", "2026-09-04T00:00:00.000Z");
    await repository.commitBatch("run-1", batch("fetched_present", true));
    await repository.beginRun("run-2", "2026-09-05T00:00:00.000Z");
    await repository.commitBatch("run-2", batch("fetched_empty", false));
    expect(coverageRows(database, "workouts")).toEqual([
      { ...window, runId: "run-2", state: "fetched_present" },
    ]);
  });

  test("a placement replaces an earlier run's placeholder on the batch's fetch window", async () => {
    const { database, repository } = open();
    using _database = database;
    const dayBatch = (heartWindow: { endAt: string; startAt: string }, samples: string[]) => {
      const batch = heartBatch(
        [
          { ...syncDay, metricKey: "steps", state: "fetched_empty" },
          { ...syncDay, metricKey: "sleep_total_minutes", state: "fetched_empty" },
          {
            ...heartWindow,
            metricKey: "heart_rate",
            state: samples.length ? "fetched_present" : "fetched_empty",
          },
        ],
        samples,
      );
      return batch;
    };
    // Run 1 did not know the day's source offset, so heart rate sat on the fetch window.
    await repository.beginRun("run-1", "2026-09-02T00:00:00.000Z");
    await repository.commitBatch("run-1", dayBatch(syncDay, []));
    expect(coverageRows(database)).toEqual([
      { ...syncDay, runId: "run-1", state: "fetched_empty" },
    ]);

    // Run 2 re-fetched the same day and placed it on its source-local window.
    await repository.beginRun("run-2", "2026-09-03T00:00:00.000Z");
    await repository.commitBatch("run-2", dayBatch(sourceDay, ["2026-09-01T08:00:00.000Z"]));
    expect(coverageRows(database)).toEqual([
      { ...sourceDay, runId: "run-2", state: "fetched_present" },
    ]);
    expect(coverageRows(database, "steps")).toEqual([
      { ...syncDay, runId: "run-2", state: "fetched_empty" },
    ]);

    // A placement on the fetch window itself is an ordinary update, and a row the same run
    // wrote is never treated as an earlier placeholder.
    await repository.beginRun("run-3", "2026-09-04T00:00:00.000Z");
    await repository.commitBatch("run-3", dayBatch(syncDay, []));
    await repository.commitBatch("run-3", dayBatch(sourceDay, ["2026-09-01T08:00:00.000Z"]));
    expect(coverageRows(database)).toEqual([
      { ...sourceDay, runId: "run-3", state: "fetched_present" },
      { ...syncDay, runId: "run-3", state: "fetched_present" },
    ]);
  });

  test("a stream whose windows overlap across runs keeps every run's conclusion", async () => {
    const { database, repository } = open();
    using _database = database;
    const stream = (window: { endAt: string; startAt: string }): SyncBatch => ({
      coverage: [{ ...window, metricKey: "hrv_ms", state: "fetched_empty" }],
      cursor: { endpoint: "/events", sourceScope: "extended:readiness", value: window.endAt },
      metrics: [],
      rawRecords: [],
    });
    const first = { endAt: "2026-09-10T00:00:00.000Z", startAt: "2026-08-20T00:00:00.000Z" };
    const second = { endAt: "2026-09-12T00:00:00.000Z", startAt: "2026-09-03T00:00:00.000Z" };
    await repository.beginRun("run-1", "2026-09-10T00:00:00.000Z");
    await repository.commitBatch("run-1", stream(first));
    await repository.beginRun("run-2", "2026-09-12T00:00:00.000Z");
    await repository.commitBatch("run-2", stream(second));
    expect(coverageRows(database, "hrv_ms")).toEqual([
      { ...first, runId: "run-1", state: "fetched_empty" },
      { ...second, runId: "run-2", state: "fetched_empty" },
    ]);
  });
});
