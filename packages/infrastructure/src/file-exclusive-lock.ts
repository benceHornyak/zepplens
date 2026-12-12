import { Database } from "bun:sqlite";
import { chmod, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

export class FileExclusiveLock {
  readonly #path: string;
  readonly #unavailableError: () => Error;

  constructor(path: string, unavailableError: () => Error) {
    if (!path) throw new Error("Lock path is required");
    this.#path = path;
    this.#unavailableError = unavailableError;
  }

  async runExclusive<Result>(operation: () => Promise<Result>): Promise<Result> {
    await mkdir(dirname(this.#path), { mode: 0o700, recursive: true });
    let database: Database | undefined;
    try {
      database = new Database(this.#path, { create: true, strict: true });
      database.exec("PRAGMA busy_timeout = 0; PRAGMA journal_mode = DELETE;");
      database.exec(
        "CREATE TABLE IF NOT EXISTS coordination_lock (id INTEGER PRIMARY KEY) STRICT;",
      );
      database.exec("BEGIN IMMEDIATE;");
      if (process.platform !== "win32") await chmod(this.#path, 0o600);
    } catch (error) {
      database?.close();
      if (isLockContention(error)) throw this.#unavailableError();
      throw error;
    }
    if (!database) throw new Error("Lock could not be acquired");

    try {
      return await operation();
    } finally {
      database.exec("ROLLBACK;");
      database.close();
    }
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
