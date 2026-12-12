import type { Database } from "bun:sqlite";

export interface Migration {
  name: string;
  sql: string;
  version: number;
}

export type DatabaseMigrationErrorCode =
  | "invalid_migration_set"
  | "migration_history_mismatch"
  | "newer_schema";

export class DatabaseMigrationError extends Error {
  constructor(
    readonly code: DatabaseMigrationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "DatabaseMigrationError";
  }
}

export const migrations: readonly Migration[] = [
  {
    name: "core provenance and honest metric states",
    sql: `
      CREATE TABLE sync_runs (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        started_at TEXT NOT NULL,
        completed_at TEXT,
        status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'partial', 'failed', 'cancelled')),
        error_code TEXT,
        CHECK ((status = 'running' AND completed_at IS NULL) OR status <> 'running')
      ) STRICT;

      CREATE TABLE raw_records (
        id INTEGER PRIMARY KEY,
        source TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        source_scope TEXT NOT NULL DEFAULT '',
        source_record_key TEXT,
        fetched_at TEXT NOT NULL,
        observed_start TEXT,
        observed_end TEXT,
        payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
        payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
        sync_run_id TEXT REFERENCES sync_runs(id),
        UNIQUE (source, endpoint, source_scope, payload_sha256)
      ) STRICT;

      CREATE TABLE metric_points (
        id INTEGER PRIMARY KEY,
        metric_key TEXT NOT NULL,
        observed_at TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('observed', 'missing')),
        missing_reason TEXT CHECK (
          missing_reason IS NULL OR
          missing_reason IN ('not_fetched', 'not_provided', 'source_gap', 'unsupported')
        ),
        value_real REAL,
        value_text TEXT,
        unit TEXT NOT NULL,
        raw_record_id INTEGER REFERENCES raw_records(id),
        CHECK (
          (state = 'observed' AND missing_reason IS NULL AND
            ((value_real IS NOT NULL AND value_text IS NULL) OR
             (value_real IS NULL AND value_text IS NOT NULL))) OR
          (state = 'missing' AND missing_reason IS NOT NULL AND
            value_real IS NULL AND value_text IS NULL)
        )
      ) STRICT;

      CREATE TABLE coverage_intervals (
        id INTEGER PRIMARY KEY,
        metric_key TEXT NOT NULL,
        source_scope TEXT NOT NULL DEFAULT '',
        start_at TEXT NOT NULL,
        end_at TEXT NOT NULL,
        state TEXT NOT NULL CHECK (
          state IN ('not_fetched', 'fetched_empty', 'fetched_present', 'failed')
        ),
        sync_run_id TEXT REFERENCES sync_runs(id),
        CHECK (start_at < end_at)
      ) STRICT;
    `,
    version: 1,
  },
  {
    name: "restart-safe cursors and query indexes",
    sql: `
      CREATE TABLE sync_cursors (
        source TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        source_scope TEXT NOT NULL DEFAULT '',
        cursor TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_successful_run_id TEXT REFERENCES sync_runs(id),
        PRIMARY KEY (source, endpoint, source_scope)
      ) STRICT;

      CREATE INDEX raw_records_observed_start_idx
        ON raw_records (observed_start, source, endpoint);
      CREATE INDEX metric_points_metric_time_idx
        ON metric_points (metric_key, observed_at);
      CREATE INDEX coverage_metric_range_idx
        ON coverage_intervals (metric_key, start_at, end_at);
      CREATE INDEX sync_runs_started_idx
        ON sync_runs (started_at DESC);
    `,
    version: 2,
  },
  {
    name: "idempotent normalized and coverage identities",
    sql: `
      CREATE UNIQUE INDEX metric_points_identity_idx
        ON metric_points (metric_key, observed_at, unit);
      CREATE UNIQUE INDEX coverage_interval_identity_idx
        ON coverage_intervals (metric_key, source_scope, start_at, end_at);
    `,
    version: 3,
  },
  {
    name: "single-account archive identity",
    sql: `
      CREATE TABLE archive_identity (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        account_fingerprint TEXT NOT NULL CHECK (length(account_fingerprint) = 64)
      ) STRICT;
    `,
    version: 4,
  },
  {
    name: "normalized private workout summaries",
    version: 5,
    sql: `CREATE TABLE workouts (
      id TEXT PRIMARY KEY CHECK(length(id) = 64),
      started_at TEXT NOT NULL,
      ended_at TEXT NOT NULL CHECK(ended_at >= started_at),
      payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
      raw_record_id INTEGER NOT NULL REFERENCES raw_records(id)
    ) STRICT;
    CREATE INDEX workouts_started_idx ON workouts(started_at, id);`,
  },
  {
    name: "workout detail heart-rate evidence",
    version: 6,
    sql: "UPDATE workouts SET payload_json = json_set(payload_json, '$.detailHeartRate', NULL);",
  },
] as const;

export const currentSchemaVersion = migrations.at(-1)?.version ?? 0;

interface ApplyMigrationOptions {
  beforeUpgrade?: (fromVersion: number, toVersion: number) => void;
  migrations?: readonly Migration[];
  now?: () => Date;
}

export interface MigrationResult {
  appliedVersions: number[];
  fromVersion: number;
  toVersion: number;
}

interface AppliedMigration {
  checksum: string;
  name: string;
  version: number;
}

export function applyMigrations(
  database: Database,
  options: ApplyMigrationOptions = {},
): MigrationResult {
  const definitions = options.migrations ?? migrations;
  validateMigrationSet(definitions);
  const latestKnown = definitions.at(-1)?.version ?? 0;
  const userVersion = readUserVersion(database);
  if (userVersion > latestKnown) {
    throw new DatabaseMigrationError("newer_schema", "Database schema is newer than this build");
  }
  database.exec("PRAGMA foreign_keys = ON;");
  // Validate the existing history before writing anything, so a refused database is unchanged.
  const applied = readAppliedMigrations(database);
  if (applied === null && userVersion !== 0) {
    throw new DatabaseMigrationError(
      "migration_history_mismatch",
      "Database migration history is missing",
    );
  }
  validateAppliedMigrations(applied ?? [], definitions);

  const fromVersion = applied?.at(-1)?.version ?? 0;
  if (userVersion !== fromVersion) {
    throw new DatabaseMigrationError(
      "migration_history_mismatch",
      "Database user version does not match migration history",
    );
  }
  const pending = definitions.filter(({ version }) => version > fromVersion);
  if (fromVersion > 0 && pending.length > 0) {
    options.beforeUpgrade?.(fromVersion, latestKnown);
  }

  const appliedVersions: number[] = [];
  for (const migration of pending) {
    const run = database.transaction(() => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          checksum TEXT NOT NULL CHECK (length(checksum) = 64),
          applied_at TEXT NOT NULL
        ) STRICT;
      `);
      database.exec(migration.sql);
      database.run(
        "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
        [
          migration.version,
          migration.name,
          migrationChecksum(migration),
          (options.now ?? (() => new Date()))().toISOString(),
        ],
      );
      database.exec(`PRAGMA user_version = ${migration.version};`);
    });
    run();
    appliedVersions.push(migration.version);
  }

  return { appliedVersions, fromVersion, toVersion: latestKnown };
}

export function assertSupportedDatabaseSchema(
  database: Database,
  definitions: readonly Migration[] = migrations,
): void {
  validateMigrationSet(definitions);
  const latestKnown = definitions.at(-1)?.version ?? 0;
  const userVersion = readUserVersion(database);
  if (userVersion > latestKnown) {
    throw new DatabaseMigrationError("newer_schema", "Database schema is newer than this build");
  }
  const applied = readAppliedMigrations(database);
  if (applied === null) {
    if (userVersion === 0) return;
    throw new DatabaseMigrationError(
      "migration_history_mismatch",
      "Database migration history is missing",
    );
  }
  validateAppliedMigrations(applied, definitions);
  if (userVersion !== (applied.at(-1)?.version ?? 0)) {
    throw new DatabaseMigrationError(
      "migration_history_mismatch",
      "Database user version does not match migration history",
    );
  }
}

export function migrationChecksum(migration: Migration): string {
  return new Bun.CryptoHasher("sha256")
    .update(`${migration.version}\u0000${migration.name}\u0000${migration.sql}`)
    .digest("hex");
}

function validateMigrationSet(definitions: readonly Migration[]): void {
  for (const [index, migration] of definitions.entries()) {
    if (migration.version !== index + 1 || !migration.name || !migration.sql.trim()) {
      throw new DatabaseMigrationError(
        "invalid_migration_set",
        "Migrations must be append-only and sequential from version 1",
      );
    }
  }
}

function validateAppliedMigrations(
  applied: readonly AppliedMigration[],
  definitions: readonly Migration[],
): void {
  const latestKnown = definitions.at(-1)?.version ?? 0;
  if (applied.some(({ version }) => version > latestKnown)) {
    throw new DatabaseMigrationError("newer_schema", "Database schema is newer than this build");
  }
  for (const [index, row] of applied.entries()) {
    const definition = definitions[index];
    if (
      !definition ||
      row.version !== index + 1 ||
      definition.name !== row.name ||
      migrationChecksum(definition) !== row.checksum
    ) {
      throw new DatabaseMigrationError(
        "migration_history_mismatch",
        "Migration history does not match this build",
      );
    }
  }
}

function readAppliedMigrations(database: Database): AppliedMigration[] | null {
  const hasHistory =
    database
      .query<{ count: number }, []>(
        "SELECT count(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
      )
      .get()?.count === 1;
  if (!hasHistory) return null;
  return database
    .query<AppliedMigration, []>(
      "SELECT version, name, checksum FROM schema_migrations ORDER BY version",
    )
    .all();
}

function readUserVersion(database: Database): number {
  return (
    database.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0
  );
}
