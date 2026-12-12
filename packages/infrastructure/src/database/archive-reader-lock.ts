import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { chmod, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ApplicationDataPaths } from "../platform-paths";
import { DatabaseLockError, FileDatabaseWriteLock } from "./file-database-write-lock";
import { findInterruptedRestoreFiles, recoverInterruptedRestore } from "./snapshots";

export class ArchiveInUseError extends DatabaseLockError {
  constructor() {
    super("Stop zepplens serve and zepplens mcp before restoring");
    this.name = "ArchiveInUseError";
  }
}

export class ArchiveRestoreInProgressError extends DatabaseLockError {
  constructor() {
    super("A database restore is in progress");
    this.name = "ArchiveRestoreInProgressError";
  }
}

export interface ArchiveReaderRegistration extends Disposable {
  release(): void;
}

export function archiveReaderLockPath(paths: Pick<ApplicationDataPaths, "root">): string {
  return join(paths.root, "archive-readers.lock");
}

/**
 * Coordinates long-running archive readers (serve, mcp) with restore, across processes.
 * Readers keep a read transaction open on a separate rollback-journal SQLite file, which
 * holds a SHARED lock; restore needs an EXCLUSIVE lock on the same file. The operating
 * system drops both locks when a process dies, so a killed reader leaves nothing stale.
 */
export class FileArchiveReaderLock {
  readonly #path: string;

  constructor(path: string) {
    if (!path) throw new Error("Archive reader lock path is required");
    this.#path = path;
  }

  async acquireShared(): Promise<ArchiveReaderRegistration> {
    const database = await this.#open(
      () => new ArchiveRestoreInProgressError(),
      (opened) => {
        opened.exec("BEGIN DEFERRED;");
        opened.query("SELECT count(*) FROM archive_readers;").get();
      },
    );
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      database.exec("ROLLBACK;");
      database.close();
    };
    return { [Symbol.dispose]: release, release };
  }

  async runExclusive<Result>(operation: () => Promise<Result>): Promise<Result> {
    const database = await this.#open(
      () => new ArchiveInUseError(),
      (opened) => opened.exec("BEGIN EXCLUSIVE;"),
    );
    try {
      return await operation();
    } finally {
      database.exec("ROLLBACK;");
      database.close();
    }
  }

  async #open(
    unavailableError: () => Error,
    lock: (database: Database) => void,
  ): Promise<Database> {
    await mkdir(dirname(this.#path), { mode: 0o700, recursive: true });
    let database: Database | undefined;
    try {
      database = new Database(this.#path, { create: true, strict: true });
      database.exec("PRAGMA busy_timeout = 0; PRAGMA journal_mode = DELETE;");
      database.exec("CREATE TABLE IF NOT EXISTS archive_readers (id INTEGER PRIMARY KEY) STRICT;");
      if (process.platform !== "win32") await chmod(this.#path, 0o600);
      lock(database);
      return database;
    } catch (error) {
      database?.close();
      if (isLockContention(error)) throw unavailableError();
      throw error;
    }
  }
}

/**
 * Registers a one-shot command (status, export, diagnostics) as an archive reader for as long as
 * it keeps the archive open: a restore never swaps the file between its open and close, where
 * closing the old file would delete the restored archive's -wal and -shm by name. Fails at once
 * while a restore runs. A killed restore's leftovers are first undone under the write lock, as a
 * writer would. Resolves to null, creating nothing, when there is no archive to read.
 */
export async function registerArchiveReader(
  paths: Pick<ApplicationDataPaths, "database" | "databaseLock" | "root">,
): Promise<ArchiveReaderRegistration | null> {
  if (!existsSync(paths.database) && findInterruptedRestoreFiles(paths.database).length === 0) {
    return null;
  }
  const registration = await new FileArchiveReaderLock(
    archiveReaderLockPath(paths),
  ).acquireShared();
  try {
    if (findInterruptedRestoreFiles(paths.database).length > 0) {
      await new FileDatabaseWriteLock(paths.databaseLock).runExclusive(async () =>
        recoverInterruptedRestore(paths.database),
      );
    }
    return registration;
  } catch (error) {
    registration.release();
    throw error;
  }
}

/** Holds the database write lock and keeps every archive reader out for a whole restore. */
export class ArchiveRestoreLock {
  readonly #readers: FileArchiveReaderLock;
  readonly #writes: FileDatabaseWriteLock;

  constructor(paths: Pick<ApplicationDataPaths, "databaseLock" | "root">) {
    this.#readers = new FileArchiveReaderLock(archiveReaderLockPath(paths));
    this.#writes = new FileDatabaseWriteLock(paths.databaseLock);
  }

  async runExclusive<Result>(operation: () => Promise<Result>): Promise<Result> {
    return this.#writes.runExclusive(() => this.#readers.runExclusive(operation));
  }
}

function isLockContention(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "SQLITE_BUSY" || error.code === "SQLITE_LOCKED")
  );
}
