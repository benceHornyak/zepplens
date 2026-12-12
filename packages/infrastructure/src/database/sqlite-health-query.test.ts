import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { applyMigrations } from "./migrations";
import { SqliteHealthQuery } from "./sqlite-health-query";

describe("SqliteHealthQuery", () => {
  test("returns bounded status and metric series without raw payloads", () => {
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    database.run(
      "INSERT INTO sync_runs (id, source, started_at, completed_at, status) VALUES ('run-1', 'zepp', ?, ?, 'succeeded')",
      ["2026-09-01T00:00:00.000Z", "2026-09-01T00:01:00.000Z"],
    );
    database.run(
      `INSERT INTO metric_points
        (metric_key, observed_at, state, value_real, unit)
       VALUES ('steps', '2026-09-01T00:00:00.000Z', 'observed', 0, 'count')`,
    );
    database.run(
      `INSERT INTO coverage_intervals
        (metric_key, source_scope, start_at, end_at, state, sync_run_id)
       VALUES ('steps', 'daily', '2026-09-01T00:00:00.000Z', '2026-09-03T00:00:00.000Z', 'fetched_present', 'run-1')`,
    );
    database.run(
      `INSERT INTO metric_points
        (metric_key, observed_at, state, missing_reason, unit)
       VALUES ('steps', '2026-09-02T00:00:00.000Z', 'missing', 'not_provided', 'count')`,
    );

    const query = new SqliteHealthQuery(database);
    expect(query.status()).toEqual({
      counts: { coverage: 1, metrics: 2, rawRecords: 0 },
      lastSync: {
        completedAt: "2026-09-01T00:01:00.000Z",
        startedAt: "2026-09-01T00:00:00.000Z",
        status: "succeeded",
      },
    });
    expect(
      query.metricSeries({
        endAt: "2026-09-03T00:00:00.000Z",
        limit: 2,
        metricKey: "steps",
        startAt: "2026-09-01T00:00:00.000Z",
      }),
    ).toEqual([
      {
        metricKey: "steps",
        observedAt: "2026-09-01T00:00:00.000Z",
        unit: "count",
        value: { state: "observed", value: 0 },
      },
      {
        metricKey: "steps",
        observedAt: "2026-09-02T00:00:00.000Z",
        unit: "count",
        value: { reason: "not_provided", state: "missing" },
      },
    ]);
    expect(
      query.coverage({
        endAt: "2026-09-02T00:00:00.000Z",
        limit: 20,
        metricKey: "steps",
        startAt: "2026-09-01T00:00:00.000Z",
      }),
    ).toEqual([
      {
        endAt: "2026-09-03T00:00:00.000Z",
        metricKey: "steps",
        sourceScope: "daily",
        startAt: "2026-09-01T00:00:00.000Z",
        state: "fetched_present",
      },
    ]);
  });

  test("rejects unbounded or invalid metric queries", () => {
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    const query = new SqliteHealthQuery(database);

    expect(() =>
      query.metricSeries({
        endAt: "2026-09-01T00:00:00.000Z",
        limit: 10_001,
        metricKey: "steps",
        startAt: "2026-09-02T00:00:00.000Z",
      }),
    ).toThrow();
  });

  test("returns the newest samples first when asked, so dense streams keep their latest value", () => {
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    const insert = database.query(
      `INSERT INTO metric_points (metric_key, observed_at, state, value_real, unit)
       VALUES ('heart_rate', ?, 'observed', ?, 'bpm')`,
    );
    const start = Date.parse("2026-09-01T00:00:00.000Z");
    const minutes = 7 * 24 * 60 + 80;
    database.transaction(() => {
      for (let index = 0; index < minutes; index += 1) {
        insert.run(new Date(start + index * 60_000).toISOString(), 60 + (index % 40));
      }
    })();
    const query = new SqliteHealthQuery(database);
    const range = {
      endAt: "2026-09-09T00:00:00.000Z",
      limit: 10_000,
      metricKey: "heart_rate",
      startAt: "2026-09-01T00:00:00.000Z",
    };
    const newest = new Date(start + (minutes - 1) * 60_000).toISOString();

    const ascending = query.metricSeries(range);
    expect(ascending[0]?.observedAt).toBe("2026-09-01T00:00:00.000Z");
    expect(ascending.at(-1)?.observedAt).not.toBe(newest);

    const descending = query.metricSeries({ ...range, order: "desc" });
    expect(descending).toHaveLength(10_000);
    expect(descending[0]?.observedAt).toBe(newest);
    expect(descending[1]?.observedAt).toBe(new Date(start + (minutes - 2) * 60_000).toISOString());
    expect(descending.at(-1)?.observedAt).toBe(
      new Date(start + (minutes - 10_000) * 60_000).toISOString(),
    );
    expect(() =>
      query.metricSeries({
        ...range,
        endAt: "2027-09-09T00:00:00.000Z",
      }),
    ).toThrow("at most 366 days");
  });

  test("coverage reads oldest-first by default and latest-ending first when asked", () => {
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    database.run(
      "INSERT INTO sync_runs (id, source, started_at, status) VALUES ('run-1', 'zepp', '2026-09-01T00:00:00.000Z', 'succeeded')",
    );
    const insert = database.query(
      `INSERT INTO coverage_intervals (metric_key, source_scope, start_at, end_at, state, sync_run_id)
       VALUES (?, 'daily:UTC', ?, ?, 'fetched_present', 'run-1')`,
    );
    const day = 86_400_000;
    const start = Date.parse("2026-09-01T00:00:00.000Z");
    database.transaction(() => {
      for (let index = 0; index < 30; index += 1) {
        for (const metricKey of ["sleep_total_minutes", "steps"]) {
          insert.run(
            metricKey,
            new Date(start + index * day).toISOString(),
            new Date(start + (index + 1) * day).toISOString(),
          );
        }
      }
      // A long interval that starts early but ends late must come back in a newest-first read.
      insert.run(
        "heart_rate",
        new Date(start).toISOString(),
        new Date(start + 30 * day).toISOString(),
      );
    })();
    const query = new SqliteHealthQuery(database);
    const range = {
      endAt: new Date(start + 30 * day).toISOString(),
      limit: 3,
      startAt: new Date(start).toISOString(),
    };

    expect(query.coverage(range).map((row) => [row.metricKey, row.startAt])).toEqual([
      ["heart_rate", "2026-09-01T00:00:00.000Z"],
      ["sleep_total_minutes", "2026-09-01T00:00:00.000Z"],
      ["steps", "2026-09-01T00:00:00.000Z"],
    ]);
    expect(
      query.coverage({ ...range, order: "desc" }).map((row) => [row.metricKey, row.endAt]),
    ).toEqual([
      ["steps", "2026-10-01T00:00:00.000Z"],
      ["sleep_total_minutes", "2026-10-01T00:00:00.000Z"],
      ["heart_rate", "2026-10-01T00:00:00.000Z"],
    ]);
    expect(
      query
        .coverage({ ...range, limit: 2, metricKey: "steps", order: "desc" })
        .map((row) => row.startAt),
    ).toEqual(["2026-09-30T00:00:00.000Z", "2026-09-29T00:00:00.000Z"]);
  });

  test("exportWorkouts iterates normalized workouts in ascending start and id order", () => {
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    database.run(
      `INSERT INTO raw_records
        (source, endpoint, fetched_at, payload_json, payload_sha256)
       VALUES ('zepp', '/workouts', '2026-09-01T00:00:00.000Z', '{"route":"private"}', ?)`,
      ["0".repeat(64)],
    );
    const makeWorkout = (idChar: string, startedAt: string, endedAt: string, sport: string) => ({
      ascentMeters: null,
      averageHeartRate: 145,
      caloriesKcal: 320,
      descentMeters: null,
      detailHeartRate: null,
      detailState: "unsupported" as const,
      distanceMeters: 5_000,
      durationSeconds: 1_800,
      endedAt,
      id: idChar.repeat(64),
      maximumHeartRate: 170,
      sport,
      startedAt,
    });
    const before = makeWorkout("0", "2026-08-31T23:59:59.000Z", "2026-09-01T00:30:00.000Z", "run");
    const first = makeWorkout("a", "2026-09-01T06:00:00.000Z", "2026-09-01T06:30:00.000Z", "run");
    const tie = makeWorkout("b", "2026-09-01T06:00:00.000Z", "2026-09-01T06:45:00.000Z", "walk");
    const second = makeWorkout(
      "c",
      "2026-09-02T07:00:00.000Z",
      "2026-09-02T07:30:00.000Z",
      "cycle",
    );
    const atEnd = makeWorkout("d", "2026-09-03T00:00:00.000Z", "2026-09-03T00:30:00.000Z", "run");
    const insert = database.query(
      `INSERT INTO workouts (id, started_at, ended_at, payload_json, raw_record_id)
       VALUES (?, ?, ?, ?, 1)`,
    );
    for (const workout of [atEnd, second, tie, before, first]) {
      insert.run(workout.id, workout.startedAt, workout.endedAt, JSON.stringify(workout));
    }

    const query = new SqliteHealthQuery(database);
    expect([
      ...query.exportWorkouts({
        endAt: "2026-09-03T00:00:00.000Z",
        startAt: "2026-09-01T00:00:00.000Z",
      }),
    ]).toEqual([first, tie, second]);
  });

  test("exportWorkouts rejects stored workout rows containing unnormalized extra fields", () => {
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    database.run(
      `INSERT INTO raw_records
        (source, endpoint, fetched_at, payload_json, payload_sha256)
       VALUES ('zepp', '/workouts', '2026-09-01T00:00:00.000Z', '{}', ?)`,
      ["0".repeat(64)],
    );
    database.run(
      `INSERT INTO workouts (id, started_at, ended_at, payload_json, raw_record_id)
       VALUES (?, '2026-09-01T06:00:00.000Z', '2026-09-01T06:30:00.000Z', ?, 1)`,
      [
        "f".repeat(64),
        JSON.stringify({
          ascentMeters: null,
          averageHeartRate: null,
          caloriesKcal: null,
          descentMeters: null,
          detailHeartRate: null,
          detailState: "unsupported",
          distanceMeters: null,
          durationSeconds: 1_800,
          endedAt: "2026-09-01T06:30:00.000Z",
          id: "f".repeat(64),
          maximumHeartRate: null,
          route: [[47.5, 19.0]],
          sport: "run",
          startedAt: "2026-09-01T06:00:00.000Z",
        }),
      ],
    );

    const query = new SqliteHealthQuery(database);
    expect(() => [
      ...query.exportWorkouts({
        endAt: "2026-09-02T00:00:00.000Z",
        startAt: "2026-09-01T00:00:00.000Z",
      }),
    ]).toThrow();
  });
});
