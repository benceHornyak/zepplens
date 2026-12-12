import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { applyMigrations, DatabaseMigrationError, type Migration, migrations } from "./migrations";

describe("applyMigrations", () => {
  test("creates the current append-only schema with honest value constraints", () => {
    using database = new Database(":memory:", { strict: true });

    const result = applyMigrations(database, {
      now: () => new Date("2026-09-01T12:00:00.000Z"),
    });

    expect(result).toEqual({ appliedVersions: [1, 2, 3, 4, 5, 6], fromVersion: 0, toVersion: 6 });
    expect(
      database
        .query<{ name: string }, []>(
          "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
        )
        .all()
        .map(({ name }) => name),
    ).toEqual([
      "archive_identity",
      "coverage_intervals",
      "metric_points",
      "raw_records",
      "schema_migrations",
      "sync_cursors",
      "sync_runs",
      "workouts",
    ]);
    const applied = database
      .query<{ appliedAt: string; checksum: string; version: number }, []>(
        "SELECT version, checksum, applied_at AS appliedAt FROM schema_migrations ORDER BY version",
      )
      .all();
    expect(applied.map(({ version }) => version)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(applied.every(({ checksum }) => /^[a-f0-9]{64}$/.test(checksum))).toBe(true);
    expect(applied.every(({ appliedAt }) => appliedAt === "2026-09-01T12:00:00.000Z")).toBe(true);
    expect(
      database.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version,
    ).toBe(6);

    database.run(
      `INSERT INTO metric_points
        (metric_key, observed_at, state, missing_reason, value_real, value_text, unit)
       VALUES (?, ?, 'observed', NULL, 0, NULL, ?)`,
      ["steps", "2026-09-01T00:00:00.000Z", "count"],
    );
    database.run(
      `INSERT INTO metric_points
        (metric_key, observed_at, state, missing_reason, value_real, value_text, unit)
       VALUES (?, ?, 'missing', 'not_provided', NULL, NULL, ?)`,
      ["resting_heart_rate", "2026-09-01T00:00:00.000Z", "bpm"],
    );
    expect(() =>
      database.run(
        `INSERT INTO metric_points
          (metric_key, observed_at, state, missing_reason, value_real, value_text, unit)
         VALUES (?, ?, 'missing', 'not_provided', 0, NULL, ?)`,
        ["steps", "2026-09-02T00:00:00.000Z", "count"],
      ),
    ).toThrow();
    expect(() =>
      database.run(
        `INSERT INTO raw_records
          (source, endpoint, fetched_at, payload_json, payload_sha256)
         VALUES ('zepp', '/fixture', ?, 'not-json', ?)`,
        ["2026-09-01T00:00:00.000Z", "0".repeat(64)],
      ),
    ).toThrow();
  });

  test("upgrades from v1 without changing existing records and calls the backup hook first", () => {
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database, { migrations: migrations.slice(0, 1) });
    database.run(
      "INSERT INTO sync_runs (id, source, started_at, status) VALUES (?, 'zepp', ?, 'running')",
      ["run-1", "2026-09-01T12:00:00.000Z"],
    );
    const observations: string[] = [];

    const result = applyMigrations(database, {
      beforeUpgrade: (fromVersion, toVersion) => {
        observations.push(`backup:${fromVersion}->${toVersion}`);
        const cursorTable = database
          .query<{ count: number }, []>(
            "SELECT count(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'sync_cursors'",
          )
          .get();
        expect(cursorTable?.count).toBe(0);
      },
    });

    expect(result).toEqual({ appliedVersions: [2, 3, 4, 5, 6], fromVersion: 1, toVersion: 6 });
    expect(observations).toEqual(["backup:1->6"]);
    expect(
      database.query<{ count: number }, []>("SELECT count(*) AS count FROM sync_runs").get(),
    ).toEqual({ count: 1 });
  });

  test("rejects checksum drift and unknown newer schemas", () => {
    using drifted = new Database(":memory:", { strict: true });
    applyMigrations(drifted);
    drifted.run("UPDATE schema_migrations SET checksum = ? WHERE version = 1", ["0".repeat(64)]);
    expect(() => applyMigrations(drifted)).toThrow(DatabaseMigrationError);
    expect(() => applyMigrations(drifted)).toThrow("Migration history does not match this build");

    using newer = new Database(":memory:", { strict: true });
    applyMigrations(newer);
    newer.run(
      "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (99, 'future', ?, ?)",
      ["f".repeat(64), "2026-09-01T12:00:00.000Z"],
    );
    expect(() => applyMigrations(newer)).toThrow("Database schema is newer than this build");

    using mismatchedUserVersion = new Database(":memory:", { strict: true });
    applyMigrations(mismatchedUserVersion);
    mismatchedUserVersion.exec("PRAGMA user_version = 99;");
    expect(() => applyMigrations(mismatchedUserVersion)).toThrow(
      "Database schema is newer than this build",
    );
  });

  test("rejects a missing migration history without writing to the database", () => {
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    database.exec("DROP TABLE schema_migrations;");
    const schemaBefore = database.query("SELECT type, name, sql FROM sqlite_master").all();

    expect(() => applyMigrations(database)).toThrow(DatabaseMigrationError);
    expect(database.query("SELECT type, name, sql FROM sqlite_master").all()).toEqual(schemaBefore);
    expect(() => applyMigrations(database)).toThrow("Database migration history is missing");
  });

  test("rolls back a failed migration completely", () => {
    using database = new Database(":memory:", { strict: true });
    const broken: Migration = {
      name: "broken migration",
      sql: "CREATE TABLE must_rollback (id INTEGER); INSERT INTO missing_table VALUES (1);",
      version: 7,
    };

    expect(() => applyMigrations(database, { migrations: [...migrations, broken] })).toThrow();
    expect(
      database
        .query<{ count: number }, []>(
          "SELECT count(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'must_rollback'",
        )
        .get(),
    ).toEqual({ count: 0 });
    expect(
      database
        .query<{ count: number }, []>("SELECT count(*) AS count FROM schema_migrations")
        .get(),
    ).toEqual({ count: 6 });
  });
});
