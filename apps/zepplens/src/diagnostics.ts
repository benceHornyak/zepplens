import { Database, SQLiteError } from "bun:sqlite";
import { statSync } from "node:fs";
import {
  assertIntegrity,
  assertSupportedDatabaseSchema,
  DatabaseIntegrityError,
  DatabaseMigrationError,
  DatabaseNotInitializedError,
  JsonAuthMetadataStore,
  SqliteHealthQuery,
} from "@zepplens/infrastructure";
import { causeChain, isCorruptDatabaseCode } from "./cli";

/** Diagnostics only reports; a lock held elsewhere should be named promptly, not waited out. */
const diagnosticBusyTimeoutMs = 250;

export type DatabaseProblem =
  | "busy"
  | "corrupt"
  | "inaccessible"
  | "migration_history_mismatch"
  | "newer_schema"
  | "unreadable";

export interface Diagnostics {
  authMetadataExists: boolean;
  authMetadataStatus: "absent" | "invalid" | "ok";
  databaseProblem: DatabaseProblem | null;
  databaseStatus: "absent" | "invalid" | "ok";
}

/** Reports local state without printing paths, account ids, secrets, or SQLite error text. */
export async function collectDiagnostics(paths: {
  authMetadata: string;
  database: string;
}): Promise<Diagnostics> {
  const authMetadataStatus = await authMetadataState(paths.authMetadata);
  let databaseStatus: Diagnostics["databaseStatus"] = "absent";
  let databaseProblem: DatabaseProblem | null = null;
  if (await Bun.file(paths.database).exists()) {
    try {
      using database = openDiagnosticDatabase(paths.database);
      new SqliteHealthQuery(database).status();
      databaseStatus = "ok";
    } catch (error) {
      databaseStatus = "invalid";
      databaseProblem = classifyDatabaseFailure(error);
    }
  }
  return {
    authMetadataExists: authMetadataStatus !== "absent",
    authMetadataStatus,
    databaseProblem,
    databaseStatus,
  };
}

async function authMetadataState(path: string): Promise<Diagnostics["authMetadataStatus"]> {
  try {
    return (await new JsonAuthMetadataStore(path).load()) ? "ok" : "absent";
  } catch {
    return "invalid";
  }
}

/** The same checks as openQueryDatabase, without creating a missing file or waiting out a lock. */
function openDiagnosticDatabase(path: string): Database {
  // Opening a page-less main file makes SQLite delete a non-empty -wal beside it; never open it.
  if (statSync(path).size === 0) throw new DatabaseNotInitializedError();
  const database = new Database(path, { readwrite: true, strict: true });
  try {
    database.exec(
      `PRAGMA query_only = ON; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = ${diagnosticBusyTimeoutMs};`,
    );
    assertIntegrity(database);
    assertSupportedDatabaseSchema(database);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

/** The integrity check has already run on the failing connection, so nothing here re-opens the file. */
function classifyDatabaseFailure(error: unknown): DatabaseProblem {
  for (const cause of causeChain(error)) {
    if (cause instanceof DatabaseMigrationError) {
      return cause.code === "invalid_migration_set" ? "unreadable" : cause.code;
    }
    if (cause instanceof DatabaseNotInitializedError) return "unreadable";
    if (cause instanceof DatabaseIntegrityError) return "corrupt";
    if (cause instanceof SQLiteError) return classifySqliteCode(cause.code);
  }
  return "unreadable";
}

function classifySqliteCode(code: string | undefined): DatabaseProblem {
  if (isCorruptDatabaseCode(code)) return "corrupt";
  if (code?.startsWith("SQLITE_BUSY") || code?.startsWith("SQLITE_LOCKED")) return "busy";
  if (
    code?.startsWith("SQLITE_CANTOPEN") ||
    code?.startsWith("SQLITE_READONLY") ||
    code === "SQLITE_PERM" ||
    code === "SQLITE_AUTH"
  ) {
    return "inaccessible";
  }
  return "unreadable";
}
