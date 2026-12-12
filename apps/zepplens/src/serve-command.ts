import type { DashboardServer } from "@zepplens/http";
import {
  type ApplicationDataPaths,
  archiveReaderLockPath,
  FileArchiveReaderLock,
  FileDatabaseWriteLock,
  openQueryDatabase,
  openWritableDatabase,
  SqliteHealthQuery,
} from "@zepplens/infrastructure";

export interface ServeArchiveOptions {
  archiveAccountId?: string | undefined;
  onReady(server: DashboardServer): Promise<void>;
  paths: Pick<ApplicationDataPaths, "backupDirectory" | "database" | "databaseLock" | "root">;
  signal: AbortSignal;
  startServer(query: SqliteHealthQuery): DashboardServer;
}

/**
 * Binds the dashboard before touching the archive, so a busy port leaves no archive behind,
 * then registers as an archive reader for as long as it serves, so restore refuses to swap
 * the file underneath the open query handle.
 */
export async function serveArchive(options: ServeArchiveOptions): Promise<void> {
  const { paths } = options;
  let opened: SqliteHealthQuery | undefined;
  const query = new Proxy({} as SqliteHealthQuery, {
    get(_target, property) {
      if (!opened) throw new Error("The archive is not open");
      const value = Reflect.get(opened, property, opened);
      return typeof value === "function" ? value.bind(opened) : value;
    },
  });
  const server = options.startServer(query);
  try {
    using _registration = await new FileArchiveReaderLock(
      archiveReaderLockPath(paths),
    ).acquireShared();
    await new FileDatabaseWriteLock(paths.databaseLock).runExclusive(async () => {
      const writable = await openWritableDatabase(paths.database, paths.backupDirectory, {
        ...(options.archiveAccountId ? { archiveAccountId: options.archiveAccountId } : {}),
      });
      writable.database.close();
    });
    using database = openQueryDatabase(paths.database);
    opened = new SqliteHealthQuery(database);
    try {
      await options.onReady(server);
      await waitForAbort(options.signal);
    } finally {
      opened = undefined;
    }
  } finally {
    await server.stop();
  }
}

async function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolve) =>
    signal.addEventListener("abort", () => resolve(), { once: true }),
  );
}
