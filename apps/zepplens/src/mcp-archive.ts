import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import {
  type ApplicationDataPaths,
  type ArchiveReaderRegistration,
  DatabaseNotInitializedError,
  openQueryDatabase,
  registerArchiveReader,
  SqliteHealthQuery,
} from "@zepplens/infrastructure";
import { CliError, causeChain, describeCommandFailure } from "./cli";

export interface McpArchive extends Disposable {
  /** The open archive, or null while none exists yet; retried on every call until one opens. */
  query(): Promise<SqliteHealthQuery | null>;
}

/**
 * Opens the archive for `zepplens mcp` at startup when it exists, failing as before when it cannot
 * be read. When there is none yet the server still starts and every later call looks again, so it
 * begins answering once the first sync lands. Once open, the read-only handle and the
 * archive-reader registration stay held until disposal: restore refuses while MCP runs.
 */
export async function openMcpArchive(
  paths: Pick<ApplicationDataPaths, "database" | "databaseLock" | "root">,
): Promise<McpArchive> {
  let opened:
    | { database: Database; query: SqliteHealthQuery; registration: ArchiveReaderRegistration }
    | undefined;
  let opening: Promise<SqliteHealthQuery | null> | undefined;
  let disposed = false;

  async function open(): Promise<SqliteHealthQuery | null> {
    let registration: ArchiveReaderRegistration | null = null;
    try {
      registration = await registerArchiveReader(paths);
      if (!registration || !existsSync(paths.database)) {
        registration?.release();
        return null;
      }
      const database = openQueryDatabase(paths.database);
      if (disposed) {
        database.close();
        registration.release();
        return null;
      }
      opened = { database, query: new SqliteHealthQuery(database), registration };
      return opened.query;
    } catch (error) {
      registration?.release();
      // The first sync may still be creating the file; it is not an archive yet.
      if ([...causeChain(error)].some((cause) => cause instanceof DatabaseNotInitializedError)) {
        return null;
      }
      // Tool errors reach the AI client verbatim, so never pass SQLite or path detail through.
      throw new CliError(describeCommandFailure(error) ?? "The local archive could not be opened");
    }
  }

  const archive: McpArchive = {
    async query() {
      if (opened) return opened.query;
      if (disposed) return null;
      opening ??= open().finally(() => {
        opening = undefined;
      });
      return opening;
    },
    [Symbol.dispose]() {
      disposed = true;
      opened?.database.close();
      opened?.registration.release();
      opened = undefined;
    },
  };
  await archive.query();
  return archive;
}
