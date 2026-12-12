import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportHealthMetrics } from "./health-export";
import { applyMigrations } from "./migrations";
import { SqliteHealthQuery } from "./sqlite-health-query";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

describe("exportHealthMetrics", () => {
  test("writes normalized JSON and CSV atomically without raw payloads", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-export-"));
    directories.push(directory);
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    database.run(
      `INSERT INTO raw_records
        (source, endpoint, fetched_at, payload_json, payload_sha256)
       VALUES ('zepp', '/private', ?, ?, ?)`,
      ["2026-09-01T00:00:00.000Z", '{"private":"must-not-export"}', "0".repeat(64)],
    );
    database.run(
      `INSERT INTO metric_points
        (metric_key, observed_at, state, value_real, unit, raw_record_id)
       VALUES ('steps', '2026-09-01T00:00:00.000Z', 'observed', 0, 'count', 1)`,
    );
    database.run(
      `INSERT INTO metric_points
        (metric_key, observed_at, state, value_real, unit, raw_record_id)
       VALUES ('steps', '2026-09-03T00:00:00.000Z', 'observed', 9, 'count', 1)`,
    );
    const query = new SqliteHealthQuery(database);
    const jsonPath = join(directory, "metrics.json");
    const csvPath = join(directory, "metrics.csv");

    const range = {
      endAt: "2026-09-02T00:00:00.000Z",
      startAt: "2026-09-01T00:00:00.000Z",
    };
    expect(await exportHealthMetrics(query, jsonPath, "json", range)).toEqual({ records: 1 });
    expect(await exportHealthMetrics(query, csvPath, "csv", range)).toEqual({ records: 1 });
    const json = await readFile(jsonPath, "utf8");
    const csv = await readFile(csvPath, "utf8");
    expect(JSON.parse(json)).toEqual({
      exportVersion: 1,
      range,
      metrics: [
        {
          metricKey: "steps",
          observedAt: "2026-09-01T00:00:00.000Z",
          unit: "count",
          value: { state: "observed", value: 0 },
        },
      ],
    });
    expect(csv).toBe(
      "metric_key,observed_at,state,missing_reason,value,unit\nsteps,2026-09-01T00:00:00.000Z,observed,,0,count\n",
    );
    expect(`${json}\n${csv}`).not.toContain("must-not-export");
    if (process.platform !== "win32") {
      expect((await stat(jsonPath)).mode & 0o777).toBe(0o600);
      expect((await stat(csvPath)).mode & 0o777).toBe(0o600);
    }
  });

  test("streams normalized workouts into JSON only when includeWorkouts is enabled", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-export-"));
    directories.push(directory);
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    database.run(
      `INSERT INTO raw_records
        (source, endpoint, fetched_at, payload_json, payload_sha256)
       VALUES ('zepp', '/private', ?, ?, ?)`,
      ["2026-09-01T00:00:00.000Z", '{"private":"must-not-export","gps":"secret"}', "0".repeat(64)],
    );
    database.run(
      `INSERT INTO metric_points
        (metric_key, observed_at, state, value_real, unit, raw_record_id)
       VALUES ('steps', '2026-09-01T00:00:00.000Z', 'observed', 1200, 'count', 1)`,
    );
    const firstWorkout = {
      ascentMeters: 42,
      averageHeartRate: 148,
      caloriesKcal: 310,
      descentMeters: 40,
      detailHeartRate: { encodedPoints: 120, maximumBpm: 172, minimumBpm: 112 },
      detailState: "fetched" as const,
      distanceMeters: 5_200,
      durationSeconds: 1_800,
      endedAt: "2026-09-01T07:30:00.000Z",
      id: "a".repeat(64),
      maximumHeartRate: 172,
      sport: "running",
      startedAt: "2026-09-01T07:00:00.000Z",
    };
    const secondWorkout = {
      ascentMeters: null,
      averageHeartRate: 118,
      caloriesKcal: 150,
      descentMeters: null,
      detailHeartRate: null,
      detailState: "unsupported" as const,
      distanceMeters: 2_500,
      durationSeconds: 1_500,
      endedAt: "2026-09-01T18:25:00.000Z",
      id: "b".repeat(64),
      maximumHeartRate: 132,
      sport: "walking",
      startedAt: "2026-09-01T18:00:00.000Z",
    };
    const outsideWorkout = {
      ...secondWorkout,
      endedAt: "2026-09-02T00:30:00.000Z",
      id: "c".repeat(64),
      startedAt: "2026-09-02T00:00:00.000Z",
    };
    const insertWorkout = database.query(
      `INSERT INTO workouts (id, started_at, ended_at, payload_json, raw_record_id)
       VALUES (?, ?, ?, ?, 1)`,
    );
    for (const workout of [outsideWorkout, secondWorkout, firstWorkout]) {
      insertWorkout.run(workout.id, workout.startedAt, workout.endedAt, JSON.stringify(workout));
    }

    const query = new SqliteHealthQuery(database);
    const range = {
      endAt: "2026-09-02T00:00:00.000Z",
      startAt: "2026-09-01T00:00:00.000Z",
    };

    const defaultPath = join(directory, "default.json");
    expect(await exportHealthMetrics(query, defaultPath, "json", range)).toEqual({ records: 1 });
    expect(JSON.parse(await readFile(defaultPath, "utf8"))).toEqual({
      exportVersion: 1,
      metrics: [
        {
          metricKey: "steps",
          observedAt: "2026-09-01T00:00:00.000Z",
          unit: "count",
          value: { state: "observed", value: 1200 },
        },
      ],
      range,
    });

    const withWorkoutsPath = join(directory, "with-workouts.json");
    expect(
      await exportHealthMetrics(query, withWorkoutsPath, "json", range, { includeWorkouts: true }),
    ).toEqual({ records: 1, workouts: 2 });
    const exportedJson = await readFile(withWorkoutsPath, "utf8");
    expect(JSON.parse(exportedJson)).toEqual({
      exportVersion: 1,
      metrics: [
        {
          metricKey: "steps",
          observedAt: "2026-09-01T00:00:00.000Z",
          unit: "count",
          value: { state: "observed", value: 1200 },
        },
      ],
      range,
      workouts: [firstWorkout, secondWorkout],
    });
    expect(exportedJson).not.toContain("must-not-export");
    expect(exportedJson).not.toContain("gps");
    if (process.platform !== "win32") {
      expect((await stat(withWorkoutsPath)).mode & 0o777).toBe(0o600);
    }

    const emptyRangePath = join(directory, "empty-workouts.json");
    const emptyRange = {
      endAt: "2026-09-01T00:00:00.000Z",
      startAt: "2026-08-31T00:00:00.000Z",
    };
    expect(
      await exportHealthMetrics(query, emptyRangePath, "json", emptyRange, {
        includeWorkouts: true,
      }),
    ).toEqual({ records: 0, workouts: 0 });
    expect(JSON.parse(await readFile(emptyRangePath, "utf8"))).toEqual({
      exportVersion: 1,
      metrics: [],
      range: emptyRange,
      workouts: [],
    });
  });

  test("rejects includeWorkouts with CSV format without writing a file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-export-"));
    directories.push(directory);
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    const query = new SqliteHealthQuery(database);
    const csvPath = join(directory, "workouts.csv");
    const range = {
      endAt: "2026-09-02T00:00:00.000Z",
      startAt: "2026-09-01T00:00:00.000Z",
    };

    await expect(
      exportHealthMetrics(query, csvPath, "csv", range, { includeWorkouts: true }),
    ).rejects.toThrow("Workouts export requires JSON format");
    expect(await Bun.file(csvPath).exists()).toBe(false);
  });
});
