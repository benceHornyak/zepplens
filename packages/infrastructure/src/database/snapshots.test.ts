import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { chmod, copyFile, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindArchiveAccount } from "./archive-identity";
import { applyMigrations } from "./migrations";
import {
  createDatabaseSnapshot,
  DatabaseSnapshotError,
  inspectDatabaseSnapshot,
  restoreDatabaseSnapshot,
} from "./snapshots";

const temporaryDirectories: string[] = [];

async function expectSnapshotFile(path: string) {
  const file = await stat(path);
  expect(file.isFile()).toBe(true);
  if (process.platform !== "win32") expect(file.mode & 0o777).toBe(0o600);
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "zepplens-snapshot-"));
  temporaryDirectories.push(path);
  return path;
}

describe("database snapshots", () => {
  test("creates an owner-only checksummed snapshot with schema and record counts", async () => {
    const directory = await temporaryDirectory();
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    database.run(
      "INSERT INTO sync_runs (id, source, started_at, status) VALUES ('run-1', 'zepp', ?, 'running')",
      ["2026-09-01T12:00:00.000Z"],
    );

    const created = await createDatabaseSnapshot(database, directory, {
      id: "checkpoint-2",
      now: () => new Date("2026-09-01T12:30:00.000Z"),
      reason: "manual",
    });
    const inspected = await inspectDatabaseSnapshot(created.databasePath);

    expect(inspected.manifest).toEqual({
      checksumSha256: created.manifest.checksumSha256,
      createdAt: "2026-09-01T12:30:00.000Z",
      formatVersion: 1,
      reason: "manual",
      recordCounts: {
        archive_identity: 0,
        coverage_intervals: 0,
        metric_points: 0,
        raw_records: 0,
        sync_cursors: 0,
        sync_runs: 1,
        workouts: 0,
      },
      schemaVersion: 6,
    });
    expect(inspected.integrity).toBe("ok");
    await expectSnapshotFile(created.databasePath);
    await expectSnapshotFile(created.manifestPath);
  });

  test("rejects byte tampering and a manifest with false record counts", async () => {
    const directory = await temporaryDirectory();
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    const first = await createDatabaseSnapshot(database, directory, { id: "tampered" });
    const bytes = await readFile(first.databasePath);
    const lastByte = bytes.at(-1);
    if (lastByte === undefined) throw new Error("Expected a non-empty SQLite snapshot");
    bytes[bytes.length - 1] = lastByte ^ 1;
    await writeFile(first.databasePath, bytes);
    expect(inspectDatabaseSnapshot(first.databasePath)).rejects.toThrow(DatabaseSnapshotError);
    expect(inspectDatabaseSnapshot(first.databasePath)).rejects.toThrow("checksum");

    const second = await createDatabaseSnapshot(database, directory, { id: "false-count" });
    const manifest = JSON.parse(await readFile(second.manifestPath, "utf8"));
    manifest.recordCounts.sync_runs = 99;
    await writeFile(second.manifestPath, `${JSON.stringify(manifest)}\n`);
    await chmod(second.manifestPath, 0o600);
    expect(inspectDatabaseSnapshot(second.databasePath)).rejects.toThrow("record counts");
  });

  test("restores a validated snapshot and preserves the replaced database as a rollback snapshot", async () => {
    const directory = await temporaryDirectory();
    const targetPath = join(directory, "zepplens.sqlite3");
    const backups = join(directory, "backups");
    using source = new Database(join(directory, "source.sqlite3"), { create: true, strict: true });
    applyMigrations(source);
    source.run(
      "INSERT INTO sync_runs (id, source, started_at, status) VALUES ('source', 'zepp', ?, 'running')",
      ["2026-09-01T12:00:00.000Z"],
    );
    source.run(
      "INSERT INTO raw_records(id,source,endpoint,source_scope,fetched_at,payload_json,payload_sha256) VALUES(1,'zepp','/workouts','test','2026-09-01T12:00:00.000Z','{}',?)",
      ["0".repeat(64)],
    );
    source.run(
      "INSERT INTO workouts(id,started_at,ended_at,payload_json,raw_record_id) VALUES(?,'2026-09-01T12:00:00.000Z','2026-09-01T12:10:00.000Z','{}',1)",
      ["a".repeat(64)],
    );
    source.exec("PRAGMA journal_mode = WAL;");
    const desired = await createDatabaseSnapshot(source, backups, { id: "desired" });

    {
      using current = new Database(targetPath, { create: true, strict: true });
      applyMigrations(current);
      current.run(
        "INSERT INTO sync_runs (id, source, started_at, status) VALUES ('current', 'zepp', ?, 'running')",
        ["2026-08-31T12:00:00.000Z"],
      );
      current.exec("PRAGMA journal_mode = WAL;");
    }

    const restored = await restoreDatabaseSnapshot(desired.databasePath, targetPath, backups, {
      id: "rollback",
    });

    using result = new Database(targetPath, { readonly: true, strict: true });
    expect(result.query<{ id: string }, []>("SELECT id FROM sync_runs").all()).toEqual([
      { id: "source" },
    ]);
    expect(restored.rollbackSnapshot?.manifest.reason).toBe("pre_restore");
    expect(desired.manifest.recordCounts.workouts).toBe(1);
    expect(result.query("SELECT count(*) AS count FROM workouts").get()).toEqual({ count: 1 });
    expect(
      (await inspectDatabaseSnapshot(restored.rollbackSnapshot?.databasePath ?? "")).manifest
        .recordCounts.sync_runs,
    ).toBe(1);
  });

  test("leaves the current database untouched when the restore source is invalid", async () => {
    const directory = await temporaryDirectory();
    const targetPath = join(directory, "zepplens.sqlite3");
    const backups = join(directory, "backups");
    {
      using current = new Database(targetPath, { create: true, strict: true });
      applyMigrations(current);
      current.run(
        "INSERT INTO sync_runs (id, source, started_at, status) VALUES ('current', 'zepp', ?, 'running')",
        ["2026-08-31T12:00:00.000Z"],
      );
    }
    await writeFile(join(directory, "invalid.sqlite3"), "not a database", { mode: 0o600 });

    expect(
      restoreDatabaseSnapshot(join(directory, "invalid.sqlite3"), targetPath, backups),
    ).rejects.toThrow(DatabaseSnapshotError);
    using result = new Database(targetPath, { readonly: true, strict: true });
    expect(result.query<{ id: string }, []>("SELECT id FROM sync_runs").all()).toEqual([
      { id: "current" },
    ]);
  });

  test("rejects a checksummed snapshot with a future user version", async () => {
    const directory = await temporaryDirectory();
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    database.exec("PRAGMA user_version = 99;");

    await expect(createDatabaseSnapshot(database, directory, { id: "future" })).rejects.toThrow(
      "not supported",
    );
  });
});

const insertSyncRun =
  "INSERT INTO sync_runs (id, source, started_at, status) VALUES (?, 'zepp', '2026-08-31T12:00:00.000Z', 'running')";

async function createArchive(path: string, runIds: readonly string[]): Promise<void> {
  using database = new Database(path, { create: true, strict: true });
  applyMigrations(database);
  database.exec("PRAGMA journal_mode = WAL;");
  database.transaction(() => {
    for (const id of runIds) database.run(insertSyncRun, [id]);
  })();
}

async function createDesiredSnapshot(directory: string, backups: string, accountId?: string) {
  using source = new Database(join(directory, "source.sqlite3"), { create: true, strict: true });
  applyMigrations(source);
  if (accountId) bindArchiveAccount(source, accountId);
  source.exec("PRAGMA journal_mode = WAL;");
  source.run(insertSyncRun, ["desired"]);
  return createDatabaseSnapshot(source, backups, { id: "desired" });
}

/** Leaves `path` as a crashed writer would: committed rows only in `-wal`, no open connection. */
async function createArchiveWithHotWal(
  directory: string,
  path: string,
  checkpointed: readonly string[],
  walOnly: readonly string[],
  prepare: (database: Database) => void = () => undefined,
): Promise<void> {
  const livePath = join(directory, "crashed-writer.sqlite3");
  await createArchive(livePath, checkpointed);
  using writer = new Database(livePath, { strict: true });
  writer.exec("PRAGMA wal_autocheckpoint = 0;");
  prepare(writer);
  for (const id of walOnly) writer.run(insertSyncRun, [id]);
  await copyFile(livePath, path);
  await copyFile(`${livePath}-wal`, `${path}-wal`);
}

function syncRunIds(path: string): string[] {
  using database = new Database(path, { readwrite: true, strict: true });
  return database
    .query<{ id: string }, []>("SELECT id FROM sync_runs ORDER BY id")
    .all()
    .map((row) => row.id);
}

async function sha256File(path: string): Promise<string> {
  return new Bun.CryptoHasher("sha256").update(await readFile(path)).digest("hex");
}

async function rejection(promise: Promise<unknown>): Promise<DatabaseSnapshotError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DatabaseSnapshotError) return error;
    throw error;
  }
  throw new Error("Expected the restore to fail");
}

describe("database restore safety", () => {
  test("refuses without touching the archive while another connection holds it open with rows only in the WAL", async () => {
    const directory = await temporaryDirectory();
    const targetPath = join(directory, "zepplens.sqlite3");
    const backups = join(directory, "backups");
    const desired = await createDesiredSnapshot(directory, backups);
    await createArchive(targetPath, ["checkpointed"]);
    using holder = new Database(targetPath, { strict: true });
    holder.exec("PRAGMA query_only = ON;");
    holder.query("SELECT count(*) FROM sync_runs").get();
    {
      using writer = new Database(targetPath, { strict: true });
      writer.exec("PRAGMA wal_autocheckpoint = 0;");
      for (let index = 0; index < 50; index += 1) writer.run(insertSyncRun, [`wal-${index}`]);
    }
    expect((await stat(`${targetPath}-wal`)).size).toBeGreaterThan(0);
    const mainBefore = await sha256File(targetPath);
    const walBefore = await sha256File(`${targetPath}-wal`);
    const backupsBefore = (await readdir(backups)).sort();

    const error = await rejection(
      restoreDatabaseSnapshot(desired.databasePath, targetPath, backups, { id: "rollback" }),
    );

    expect(error.message).toContain("in use");
    expect(error.rollbackPath).toBeUndefined();
    expect(await sha256File(targetPath)).toBe(mainBefore);
    expect(await sha256File(`${targetPath}-wal`)).toBe(walBefore);
    expect((await readdir(backups)).sort()).toEqual(backupsBefore);
    expect(holder.query("SELECT count(*) AS count FROM sync_runs").get()).toEqual({ count: 51 });
    holder.close();
    expect(syncRunIds(targetPath)).toHaveLength(51);
  });

  test("puts the complete previous archive back, WAL rows included, when a post-swap check fails", async () => {
    const directory = await temporaryDirectory();
    const targetPath = join(directory, "zepplens.sqlite3");
    const backups = join(directory, "backups");
    const desired = await createDesiredSnapshot(directory, backups);
    const walOnly = Array.from({ length: 50 }, (_, index) => `wal-${index}`);
    await createArchiveWithHotWal(directory, targetPath, ["checkpointed"], walOnly);
    const expected = ["checkpointed", ...walOnly].sort();

    const error = await rejection(
      restoreDatabaseSnapshot(desired.databasePath, targetPath, backups, {
        afterSwap: () => {
          throw new Error("injected post-swap failure");
        },
        id: "rollback",
      }),
    );

    expect(error.message).toBe("Database restore failed and the previous database was retained");
    expect(error.rollbackPath).toBe(join(backups, "zepplens-rollback.sqlite3"));
    expect(syncRunIds(targetPath)).toEqual(expected);
    const rollback = await inspectDatabaseSnapshot(error.rollbackPath ?? "");
    expect(rollback.manifest.reason).toBe("pre_restore");
    expect(rollback.manifest.recordCounts.sync_runs).toBe(51);
    expect(
      (await readdir(directory)).filter(
        (name) => name.endsWith(".restore") || name.includes(".rollback"),
      ),
    ).toEqual([]);
  });

  test("never applies the previous archive's WAL to the restored database", async () => {
    const directory = await temporaryDirectory();
    const targetPath = join(directory, "zepplens.sqlite3");
    const backups = join(directory, "backups");
    const desired = await createDesiredSnapshot(directory, backups);
    await createArchiveWithHotWal(directory, targetPath, ["checkpointed"], ["wal-only"]);

    const restored = await restoreDatabaseSnapshot(desired.databasePath, targetPath, backups, {
      id: "rollback",
    });

    expect(syncRunIds(targetPath)).toEqual(["desired"]);
    expect(restored.rollbackPath).toBe(restored.rollbackSnapshot?.databasePath ?? "");
    expect(restored.rollbackSnapshot?.manifest.recordCounts.sync_runs).toBe(2);
  });

  test("preserves a corrupt current archive byte for byte and then restores the snapshot", async () => {
    const directory = await temporaryDirectory();
    const targetPath = join(directory, "zepplens.sqlite3");
    const backups = join(directory, "backups");
    const desired = await createDesiredSnapshot(directory, backups);
    await createArchive(
      targetPath,
      Array.from({ length: 400 }, (_, index) => `run-${index}`),
    );
    let rootPage: number;
    {
      using database = new Database(targetPath, { strict: true });
      rootPage =
        database
          .query<{ rootpage: number }, []>(
            "SELECT rootpage FROM sqlite_master WHERE name = 'sync_runs'",
          )
          .get()?.rootpage ?? 0;
    }
    const bytes = await readFile(targetPath);
    bytes.fill(0xff, (rootPage - 1) * 4096 + 8, (rootPage - 1) * 4096 + 2008);
    await writeFile(targetPath, bytes);
    const corruptSha = await sha256File(targetPath);

    const restored = await restoreDatabaseSnapshot(desired.databasePath, targetPath, backups, {
      id: "rollback",
    });

    expect(restored.rollbackSnapshot).toBeNull();
    expect(restored.rollbackPath).toBe(join(backups, "zepplens-rollback-unreadable.sqlite3"));
    expect(await sha256File(restored.rollbackPath ?? "")).toBe(corruptSha);
    await expectSnapshotFile(restored.rollbackPath ?? "");
    expect(syncRunIds(targetPath)).toEqual(["desired"]);
  });

  test("keeps the WAL beside an empty archive file when restoring over it", async () => {
    const directory = await temporaryDirectory();
    const targetPath = join(directory, "zepplens.sqlite3");
    const backups = join(directory, "backups");
    // A bound snapshot makes restore read the current archive's account first.
    const desired = await createDesiredSnapshot(directory, backups, "100000001");
    await writeFile(targetPath, "", { mode: 0o600 });
    const wal = Buffer.from("committed rows that only live in this write-ahead log");
    await writeFile(`${targetPath}-wal`, wal, { mode: 0o600 });

    const restored = await restoreDatabaseSnapshot(desired.databasePath, targetPath, backups, {
      id: "rollback",
    });

    expect(restored.rollbackSnapshot).toBeNull();
    expect(restored.rollbackPath).toBe(join(backups, "zepplens-rollback-unreadable.sqlite3"));
    expect((await readFile(restored.rollbackPath ?? "")).length).toBe(0);
    expect(Buffer.compare(await readFile(`${restored.rollbackPath}-wal`), wal)).toBe(0);
    expect(syncRunIds(targetPath)).toEqual(["desired"]);
  });

  test("preserves a file that is not a database and then restores the snapshot", async () => {
    const directory = await temporaryDirectory();
    const targetPath = join(directory, "zepplens.sqlite3");
    const backups = join(directory, "backups");
    const desired = await createDesiredSnapshot(directory, backups);
    await writeFile(targetPath, "not a database\n".repeat(300), { mode: 0o600 });

    const restored = await restoreDatabaseSnapshot(desired.databasePath, targetPath, backups, {
      id: "rollback",
    });

    expect(await readFile(restored.rollbackPath ?? "", "utf8")).toBe(
      "not a database\n".repeat(300),
    );
    expect(syncRunIds(targetPath)).toEqual(["desired"]);
  });

  test("preserves a newer-schema current archive with its WAL and then restores the snapshot", async () => {
    const directory = await temporaryDirectory();
    const targetPath = join(directory, "zepplens.sqlite3");
    const backups = join(directory, "backups");
    const desired = await createDesiredSnapshot(directory, backups);
    await createArchiveWithHotWal(directory, targetPath, ["checkpointed"], ["wal-only"], (db) =>
      db.exec("PRAGMA user_version = 99;"),
    );
    const mainSha = await sha256File(targetPath);
    const walSha = await sha256File(`${targetPath}-wal`);

    const restored = await restoreDatabaseSnapshot(desired.databasePath, targetPath, backups, {
      id: "rollback",
    });

    const preserved = restored.rollbackPath ?? "";
    expect(preserved).toBe(join(backups, "zepplens-rollback-unreadable.sqlite3"));
    expect(await sha256File(preserved)).toBe(mainSha);
    expect(await sha256File(`${preserved}-wal`)).toBe(walSha);
    await expectSnapshotFile(`${preserved}-wal`);
    {
      using copy = new Database(preserved, { readwrite: true, strict: true });
      expect(copy.query("PRAGMA user_version").get()).toEqual({ user_version: 99 });
      expect(copy.query("SELECT count(*) AS count FROM sync_runs").get()).toEqual({ count: 2 });
    }
    expect(syncRunIds(targetPath)).toEqual(["desired"]);
  });

  test("puts an unreadable archive back and reports its preserved copy when the restore fails", async () => {
    const directory = await temporaryDirectory();
    const targetPath = join(directory, "zepplens.sqlite3");
    const backups = join(directory, "backups");
    const desired = await createDesiredSnapshot(directory, backups);
    await writeFile(targetPath, "not a database\n".repeat(300), { mode: 0o600 });

    const error = await rejection(
      restoreDatabaseSnapshot(desired.databasePath, targetPath, backups, {
        afterSwap: () => {
          throw new Error("injected post-swap failure");
        },
        id: "rollback",
      }),
    );

    expect(error.rollbackPath).toBe(join(backups, "zepplens-rollback-unreadable.sqlite3"));
    expect(await readFile(targetPath, "utf8")).toBe("not a database\n".repeat(300));
  });

  test("inspects and restores a snapshot without creating files next to it", async () => {
    const directory = await temporaryDirectory();
    const targetPath = join(directory, "zepplens.sqlite3");
    const backups = join(directory, "backups");
    const snapshots = join(directory, "snapshots");
    const desired = await createDesiredSnapshot(directory, snapshots);
    expect((await readFile(desired.databasePath)).subarray(18, 20)).toEqual(Buffer.from([2, 2]));
    await createArchive(targetPath, ["current"]);
    const before = (await readdir(snapshots)).sort();
    const shaBefore = await sha256File(desired.databasePath);

    await inspectDatabaseSnapshot(desired.databasePath);
    await restoreDatabaseSnapshot(desired.databasePath, targetPath, backups);

    expect((await readdir(snapshots)).sort()).toEqual(before);
    expect(await sha256File(desired.databasePath)).toBe(shaBefore);
    expect(syncRunIds(targetPath)).toEqual(["desired"]);
  });

  test("refuses an invalid snapshot before making any rollback copy", async () => {
    const directory = await temporaryDirectory();
    const targetPath = join(directory, "zepplens.sqlite3");
    const backups = join(directory, "backups");
    const desired = await createDesiredSnapshot(directory, join(directory, "snapshots"));
    const manifest = JSON.parse(await readFile(desired.manifestPath, "utf8"));
    manifest.recordCounts.sync_runs = 2;
    await writeFile(desired.manifestPath, `${JSON.stringify(manifest)}\n`);
    await createArchive(targetPath, ["current"]);
    const shaBefore = await sha256File(targetPath);

    const error = await rejection(
      restoreDatabaseSnapshot(desired.databasePath, targetPath, backups),
    );

    expect(error.message).toBe("Snapshot record counts do not match its manifest");
    expect(error.rollbackPath).toBeUndefined();
    expect(await readdir(directory)).not.toContain("backups");
    expect(await sha256File(targetPath)).toBe(shaBefore);
  });
});
