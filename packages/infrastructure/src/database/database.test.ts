import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { copyFile, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArchiveAccountMismatchError, readArchiveFingerprint } from "./archive-identity";
import {
  assertIntegrity,
  DatabaseIntegrityError,
  DatabaseNotInitializedError,
  openQueryDatabase,
  openWritableDatabase,
} from "./database";
import { applyMigrations, migrations } from "./migrations";
import {
  createDatabaseSnapshot,
  InterruptedRestoreError,
  inspectDatabaseSnapshot,
  restoreDatabaseSnapshot,
} from "./snapshots";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

async function createLegacyVersionThreeArchive(path: string): Promise<void> {
  using legacy = new Database(path, { create: true, strict: true });
  applyMigrations(legacy, { migrations: migrations.slice(0, 3) });
  legacy.run(
    `INSERT INTO metric_points
      (metric_key, observed_at, state, value_real, unit)
     VALUES ('steps', '2026-09-01T00:00:00.000Z', 'observed', 1, 'count')`,
  );
}

function storedFingerprint(path: string): string | null {
  using reader = openQueryDatabase(path);
  return readArchiveFingerprint(reader);
}

async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "zepplens-database-"));
  temporaryDirectories.push(path);
  return path;
}

const insertSyncRun =
  "INSERT INTO sync_runs (id, source, started_at, status) VALUES (?, 'zepp', '2026-08-31T12:00:00.000Z', 'running')";
const restoreId = "0b7e9f5c-1d2e-4f3a-8b9c-0d1e2f3a4b5c";
const otherRestoreId = "6f1d2c3b-4a59-4e8d-9c7b-a6f5e4d3c2b1";
const restoreKiller = join(import.meta.dir, "fixtures", "restore-until-killed.ts");

async function createArchive(path: string, runIds: readonly string[]): Promise<void> {
  using database = new Database(path, { create: true, strict: true });
  applyMigrations(database);
  database.exec("PRAGMA journal_mode = WAL;");
  for (const id of runIds) database.run(insertSyncRun, [id]);
}

/** Copies an archive whose newest rows are only in its WAL to `mainPath` and `${mainPath}-wal`. */
async function copyArchiveWithHotWal(
  directory: string,
  mainPath: string,
  checkpointed: readonly string[],
  walOnly: readonly string[],
): Promise<void> {
  const livePath = join(directory, "live-writer.sqlite3");
  await createArchive(livePath, checkpointed);
  using writer = new Database(livePath, { strict: true });
  writer.exec("PRAGMA wal_autocheckpoint = 0;");
  for (const id of walOnly) writer.run(insertSyncRun, [id]);
  await copyFile(livePath, mainPath);
  await copyFile(`${livePath}-wal`, `${mainPath}-wal`);
}

function syncRunIds(path: string): string[] {
  using database = openQueryDatabase(path);
  return database
    .query<{ id: string }, []>("SELECT id FROM sync_runs ORDER BY id")
    .all()
    .map((row) => row.id);
}

async function restoreLeftovers(directory: string): Promise<string[]> {
  return (await readdir(directory))
    .filter((name) => name.endsWith(".restore") || name.includes(".rollback"))
    .sort();
}

async function fileHashes(directory: string): Promise<Record<string, string>> {
  const names = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
  const entries = await Promise.all(
    names.map(async (name) => [
      name,
      new Bun.CryptoHasher("sha256").update(await readFile(join(directory, name))).digest("hex"),
    ]),
  );
  return Object.fromEntries(entries);
}

function thrownBy(operation: () => unknown): unknown {
  try {
    operation();
  } catch (error) {
    return error;
  }
  throw new Error("Expected the operation to throw");
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected the operation to reject");
}

describe("database connections", () => {
  test("backs up and validates an existing database before upgrading it", async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, "zepplens.sqlite3");
    {
      using versionOne = new Database(path, { create: true, strict: true });
      applyMigrations(versionOne, { migrations: migrations.slice(0, 1) });
      versionOne.run(
        "INSERT INTO sync_runs (id, source, started_at, status) VALUES ('preserved', 'zepp', ?, 'running')",
        ["2026-09-01T12:00:00.000Z"],
      );
    }

    const opened = await openWritableDatabase(path, join(directory, "backups"), {
      snapshotId: "before-v2",
    });
    using database = opened.database;

    expect(opened.migration).toEqual({
      appliedVersions: [2, 3, 4, 5, 6],
      fromVersion: 1,
      toVersion: 6,
    });
    expect(opened.preMigrationSnapshot?.manifest.reason).toBe("pre_migration");
    expect(
      (await inspectDatabaseSnapshot(opened.preMigrationSnapshot?.databasePath ?? "")).manifest
        .schemaVersion,
    ).toBe(1);
    expect(database.query<{ id: string }, []>("SELECT id FROM sync_runs").all()).toEqual([
      { id: "preserved" },
    ]);
  });

  test("opens readers in query-only mode", async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, "zepplens.sqlite3");
    const opened = await openWritableDatabase(path, join(directory, "backups"));
    opened.database.close();

    using reader = openQueryDatabase(path);
    expect(reader.query<{ query_only: number }, []>("PRAGMA query_only").get()?.query_only).toBe(1);
    expect(() =>
      reader.run(
        "INSERT INTO sync_runs (id, source, started_at, status) VALUES ('forbidden', 'zepp', ?, 'running')",
        ["2026-09-01T12:00:00.000Z"],
      ),
    ).toThrow();
  });

  test("adopts a data-bearing legacy archive only for the authenticated account", async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, "zepplens.sqlite3");
    await createLegacyVersionThreeArchive(path);

    const opened = await openWritableDatabase(path, join(directory, "backups"), {
      archiveAccountId: "123456",
    });
    opened.database.close();

    using reader = openQueryDatabase(path);
    const fingerprint = reader
      .query<{ value: string }, []>(
        "SELECT account_fingerprint AS value FROM archive_identity WHERE singleton = 1",
      )
      .get()?.value;
    expect(fingerprint).toMatch(/^zl2:[A-Za-z0-9_-]{60}$/);
    expect(fingerprint).not.toContain("123456");
  });

  test("keeps a legacy archive migrated while logged out adoptable by the first account", async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, "zepplens.sqlite3");
    const backups = join(directory, "backups");
    await createLegacyVersionThreeArchive(path);

    const loggedOut = await openWritableDatabase(path, backups);
    loggedOut.database.close();
    expect(loggedOut.migration.fromVersion).toBe(3);
    expect(storedFingerprint(path)).toBeNull();

    const owner = await openWritableDatabase(path, backups, { archiveAccountId: "123456" });
    owner.database.close();
    expect(storedFingerprint(path)).toMatch(/^zl2:/);

    await expect(
      openWritableDatabase(path, backups, { archiveAccountId: "654321" }),
    ).rejects.toThrow(ArchiveAccountMismatchError);
    const again = await openWritableDatabase(path, backups, { archiveAccountId: "123456" });
    again.database.close();
  });

  test("rewrites a version 1 account fingerprint to version 2 on a verified writable open", async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, "zepplens.sqlite3");
    const backups = join(directory, "backups");
    {
      using database = new Database(path, { create: true, strict: true });
      applyMigrations(database);
      database.run("INSERT INTO archive_identity (singleton, account_fingerprint) VALUES (1, ?)", [
        new Bun.CryptoHasher("sha256").update("zepplens-account\u0000123456").digest("hex"),
      ]);
    }

    await expect(
      openWritableDatabase(path, backups, { archiveAccountId: "654321" }),
    ).rejects.toThrow(ArchiveAccountMismatchError);
    expect(storedFingerprint(path)).toMatch(/^[a-f0-9]{64}$/);

    const owner = await openWritableDatabase(path, backups, { archiveAccountId: "123456" });
    owner.database.close();
    const upgraded = storedFingerprint(path);
    expect(upgraded).toMatch(/^zl2:[A-Za-z0-9_-]{60}$/);

    const again = await openWritableDatabase(path, backups, { archiveAccountId: "123456" });
    again.database.close();
    expect(storedFingerprint(path)).toBe(upgraded);
    await expect(
      openWritableDatabase(path, backups, { archiveAccountId: "654321" }),
    ).rejects.toThrow(ArchiveAccountMismatchError);
  });

  test("refuses a database without migration history and leaves the file unchanged", async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, "zepplens.sqlite3");
    {
      using database = new Database(path, { create: true, strict: true });
      applyMigrations(database);
      database.exec("DROP TABLE schema_migrations;");
    }
    const before = new Bun.CryptoHasher("sha256")
      .update(await Bun.file(path).bytes())
      .digest("hex");

    await expect(openWritableDatabase(path, join(directory, "backups"))).rejects.toThrow(
      "Database migration history is missing",
    );
    expect(new Bun.CryptoHasher("sha256").update(await Bun.file(path).bytes()).digest("hex")).toBe(
      before,
    );
  });

  test("reports integrity failures with a typed error", () => {
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    database.exec("PRAGMA foreign_keys = OFF;");
    database.run(
      "INSERT INTO coverage_intervals (metric_key, start_at, end_at, state, sync_run_id) VALUES ('steps', '2026-09-01T00:00:00.000Z', '2026-09-02T00:00:00.000Z', 'fetched_present', 'missing-run')",
    );

    expect(() => assertIntegrity(database)).toThrow(DatabaseIntegrityError);
    expect(() => assertIntegrity(database)).toThrow("Database foreign key integrity check failed");
  });

  test("rejects a corrupt existing database instead of replacing it", async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, "zepplens.sqlite3");
    await writeFile(path, "not sqlite", { mode: 0o600 });

    await expect(openWritableDatabase(path, join(directory, "backups"))).rejects.toThrow(
      "Database could not be opened safely",
    );
    expect(await Bun.file(path).text()).toBe("not sqlite");
  });
});

describe("interrupted restores", () => {
  test("puts back an archive a crashed restore moved aside before the restored copy was in place", async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, "zepplens.sqlite3");
    const displaced = `${path}.${restoreId}.rollback`;
    await copyArchiveWithHotWal(directory, displaced, ["checkpointed"], ["wal-only"]);
    await writeFile(`${path}.${otherRestoreId}.restore`, "partially staged snapshot");

    const refused = thrownBy(() => openQueryDatabase(path));
    expect(refused).toBeInstanceOf(InterruptedRestoreError);
    expect((refused as Error).message).toContain(displaced);
    expect(await Bun.file(path).exists()).toBe(false);

    const opened = await openWritableDatabase(path, join(directory, "backups"));
    opened.database.close();

    expect(opened.migration.appliedVersions).toEqual([]);
    expect(await restoreLeftovers(directory)).toEqual([]);
    expect(syncRunIds(path)).toEqual(["checkpointed", "wal-only"]);
  });

  test("refuses to choose between a restored copy and the archive a killed restore moved aside", async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, "zepplens.sqlite3");
    const backups = join(directory, "backups");
    await createArchive(path, ["current"]);
    const desired = await (async () => {
      using source = new Database(join(directory, "source.sqlite3"), {
        create: true,
        strict: true,
      });
      applyMigrations(source);
      source.run(insertSyncRun, ["desired"]);
      return createDatabaseSnapshot(source, backups, { id: "desired" });
    })();

    const restore = Bun.spawn(
      [process.execPath, restoreKiller, desired.databasePath, path, backups],
      {
        stderr: "pipe",
        stdout: "pipe",
      },
    );
    const stdout = restore.stdout.getReader();
    expect(new TextDecoder().decode((await stdout.read()).value)).toBe("swapped\n");
    restore.kill("SIGKILL");
    await restore.exited;

    const leftovers = await restoreLeftovers(directory);
    const displacedName = leftovers.find((name) => name.endsWith(".rollback"));
    expect(displacedName).toBeDefined();
    expect(leftovers.every((name) => name.startsWith(displacedName ?? ""))).toBe(true);
    const displaced = join(directory, displacedName ?? "");
    const before = await fileHashes(directory);

    for (const error of [
      await rejectionOf(openWritableDatabase(path, backups)),
      thrownBy(() => openQueryDatabase(path)),
      await rejectionOf(restoreDatabaseSnapshot(desired.databasePath, path, backups)),
    ]) {
      expect(error).toBeInstanceOf(InterruptedRestoreError);
      expect((error as Error).message).toBe(
        `An interrupted restore left the previous archive at ${displaced}; stop ZeppLens, then either move it (with any -wal and -shm files beside it) back to ${path} in place of that file and its -wal and -shm files, or delete it to keep the current archive`,
      );
    }
    expect(await fileHashes(directory)).toEqual(before);

    // The moved-aside file is in WAL mode, which an in-memory copy cannot open; bytes 18-19 select it.
    const previousBytes = await readFile(displaced);
    previousBytes.fill(1, 18, 20);
    using previous = Database.deserialize(previousBytes, true);
    expect(previous.query("SELECT id FROM sync_runs").all()).toEqual([{ id: "current" }]);
  });

  test("refuses to put an archive back next to a stray WAL at the archive path", async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, "zepplens.sqlite3");
    await createArchive(`${path}.${restoreId}.rollback`, ["previous"]);
    await writeFile(`${path}-wal`, "stray wal");
    const before = await fileHashes(directory);

    expect(
      await rejectionOf(openWritableDatabase(path, join(directory, "backups"))),
    ).toBeInstanceOf(InterruptedRestoreError);
    expect(await fileHashes(directory)).toEqual(before);
  });

  test("refuses when more than one restore left an archive aside", async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, "zepplens.sqlite3");
    await createArchive(`${path}.${restoreId}.rollback`, ["first"]);
    await createArchive(`${path}.${otherRestoreId}.rollback`, ["second"]);
    const before = await fileHashes(directory);

    const error = await rejectionOf(openWritableDatabase(path, join(directory, "backups")));
    expect(error).toBeInstanceOf(InterruptedRestoreError);
    expect((error as Error).message).toContain(`${path}.${otherRestoreId}.rollback`);
    expect(await fileHashes(directory)).toEqual(before);
  });

  test("removes a staged copy left by a restore that never moved the archive", async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, "zepplens.sqlite3");
    await createArchive(path, ["current"]);
    await writeFile(`${path}.${restoreId}.restore`, "partially staged snapshot");

    expect(syncRunIds(path)).toEqual(["current"]);
    const opened = await openWritableDatabase(path, join(directory, "backups"));
    opened.database.close();

    expect(await restoreLeftovers(directory)).toEqual([]);
    expect(syncRunIds(path)).toEqual(["current"]);
  });
});

describe("uninitialized archives", () => {
  test("rejects an empty archive file with a typed error and leaves it empty", async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, "zepplens.sqlite3");
    await writeFile(path, "");

    const error = thrownBy(() => openQueryDatabase(path));
    const cause = (error as Error).cause;
    expect(cause).toBeInstanceOf(DatabaseNotInitializedError);
    expect(cause).toBeInstanceOf(DatabaseIntegrityError);
    expect((await stat(path)).size).toBe(0);
  });

  test("rejects a SQLite file that has no ZeppLens schema", async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, "zepplens.sqlite3");
    {
      using other = new Database(path, { create: true, strict: true });
      other.exec("CREATE TABLE notes (body TEXT);");
    }

    expect((thrownBy(() => openQueryDatabase(path)) as Error).cause).toBeInstanceOf(
      DatabaseNotInitializedError,
    );
  });

  test("keeps a WAL with content that sits next to an empty or missing archive file", async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, "zepplens.sqlite3");
    await copyArchiveWithHotWal(directory, join(directory, "source.sqlite3"), [], ["wal-only"]);
    await copyFile(join(directory, "source.sqlite3-wal"), `${path}-wal`);
    const walSize = (await stat(`${path}-wal`)).size;
    expect(walSize).toBeGreaterThan(0);

    const missing = await rejectionOf(openWritableDatabase(path, join(directory, "backups")));
    expect((missing as Error).cause).toBeInstanceOf(DatabaseIntegrityError);
    expect(await Bun.file(path).exists()).toBe(false);
    await writeFile(path, "");
    const empty = await rejectionOf(openWritableDatabase(path, join(directory, "backups")));
    expect((empty as Error).cause).toBeInstanceOf(DatabaseIntegrityError);
    expect((thrownBy(() => openQueryDatabase(path)) as Error).cause).toBeInstanceOf(
      DatabaseNotInitializedError,
    );

    expect((await stat(`${path}-wal`)).size).toBe(walSize);
    expect((await stat(path)).size).toBe(0);
  });

  test("initializes an empty archive file on a writable open", async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, "zepplens.sqlite3");
    await writeFile(path, "");

    const opened = await openWritableDatabase(path, join(directory, "backups"));
    opened.database.close();

    expect(opened.migration.fromVersion).toBe(0);
    expect(syncRunIds(path)).toEqual([]);
  });

  test("never creates a missing archive", async () => {
    const directory = await temporaryDirectory();
    const path = join(directory, "zepplens.sqlite3");

    expect(() => openQueryDatabase(path)).toThrow();
    expect(await Bun.file(path).exists()).toBe(false);
  });
});
