import { Database } from "bun:sqlite";
import { statSync } from "node:fs";
import { chmod, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { bindArchiveAccount } from "./archive-identity";
import { applyMigrations, assertSupportedDatabaseSchema, type MigrationResult } from "./migrations";
import {
  assertNoInterruptedRestore,
  type CreatedDatabaseSnapshot,
  createDatabaseSnapshot,
  recoverInterruptedRestore,
} from "./snapshots";

class PreMigrationBackupRequired extends Error {}

export class DatabaseIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DatabaseIntegrityError";
  }
}

/** The file at the archive path is empty, or a SQLite file that ZeppLens never initialized. */
export class DatabaseNotInitializedError extends DatabaseIntegrityError {
  constructor() {
    super("Database has no ZeppLens schema");
    this.name = "DatabaseNotInitializedError";
  }
}

interface OpenWritableDatabaseOptions {
  archiveAccountId?: string;
  now?: () => Date;
  snapshotId?: string;
}

export interface OpenedWritableDatabase {
  database: Database;
  migration: MigrationResult;
  preMigrationSnapshot: CreatedDatabaseSnapshot | null;
}

/** Callers hold the database write lock, which also keeps a restore from running. */
export async function openWritableDatabase(
  path: string,
  backupDirectory: string,
  options: OpenWritableDatabaseOptions = {},
): Promise<OpenedWritableDatabase> {
  // Before anything can create a new, empty archive where a killed restore left none.
  recoverInterruptedRestore(path);
  await mkdir(dirname(path), { mode: 0o700, recursive: true });
  let database: Database | undefined;
  try {
    assertNoWalWithoutArchive(path);
    database = new Database(path, { create: true, strict: true });
    database.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    assertIntegrity(database);
  } catch (error) {
    database?.close();
    throw new Error("Database could not be opened safely", { cause: error });
  }

  let preMigrationSnapshot: CreatedDatabaseSnapshot | null = null;
  let migration: MigrationResult;
  try {
    try {
      migration = applyMigrations(database, {
        beforeUpgrade: () => {
          throw new PreMigrationBackupRequired();
        },
        ...(options.now ? { now: options.now } : {}),
      });
    } catch (error) {
      if (!(error instanceof PreMigrationBackupRequired)) throw error;
      preMigrationSnapshot = await createDatabaseSnapshot(database, backupDirectory, {
        ...(options.snapshotId ? { id: options.snapshotId } : {}),
        ...(options.now ? { now: options.now } : {}),
        reason: "pre_migration",
      });
      migration = applyMigrations(database, options.now ? { now: options.now } : {});
    }
    if (options.archiveAccountId) {
      bindArchiveAccount(database, options.archiveAccountId);
    }
    assertIntegrity(database);
    database.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
    if (process.platform !== "win32") await chmod(path, 0o600);
    return { database, migration, preMigrationSnapshot };
  } catch (error) {
    database.close();
    throw error;
  }
}

/**
 * Opens an existing archive for queries; it never creates one. Callers are registered archive
 * readers or hold the database write lock, so no restore can start while the handle is open.
 */
export function openQueryDatabase(path: string): Database {
  assertNoInterruptedRestore(path);
  let database: Database | undefined;
  try {
    if (fileSize(path) === 0) throw new DatabaseNotInitializedError();
    database = new Database(path, { readwrite: true, strict: true });
    database.exec("PRAGMA query_only = ON; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    assertIntegrity(database);
    assertSupportedDatabaseSchema(database);
    assertZeppLensSchema(database);
  } catch (error) {
    database?.close();
    throw new Error("Read-only database could not be opened safely", { cause: error });
  }
  return database;
}

export function assertIntegrity(database: Database): void {
  const quickCheck = database
    .query<{ quick_check: string }, []>("PRAGMA quick_check")
    .get()?.quick_check;
  if (quickCheck !== "ok") throw new DatabaseIntegrityError("Database integrity check failed");
  const foreignKeyViolation = database
    .query<Record<string, unknown>, []>("PRAGMA foreign_key_check")
    .get();
  if (foreignKeyViolation) {
    throw new DatabaseIntegrityError("Database foreign key integrity check failed");
  }
}

// The migration checks accept user version 0 so a writable open can initialize a new archive; a
// reader has nothing to initialize, so an empty or foreign SQLite file is not an archive to it.
function assertZeppLensSchema(database: Database): void {
  const userVersion = database
    .query<{ user_version: number }, []>("PRAGMA user_version")
    .get()?.user_version;
  if (!userVersion) throw new DatabaseNotInitializedError();
}

// SQLite deletes the -wal beside a main file with no pages when it opens it, so an empty or
// missing main file next to a WAL with content (committed rows only the WAL holds) is never opened.
function assertNoWalWithoutArchive(path: string): void {
  if (!fileSize(path) && fileSize(`${path}-wal`)) {
    throw new DatabaseIntegrityError("Database file is empty but its WAL is not");
  }
}

function fileSize(path: string): number | undefined {
  return statSync(path, { throwIfNoEntry: false })?.size;
}
