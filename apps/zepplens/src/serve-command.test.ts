import { describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DashboardServerError, startDashboardServer } from "@zepplens/http";
import {
  ArchiveInUseError,
  ArchiveRestoreInProgressError,
  ArchiveRestoreLock,
  archiveReaderLockPath,
  FileArchiveReaderLock,
} from "@zepplens/infrastructure";
import { serveArchive } from "./serve-command";

async function archivePaths() {
  const root = join(await mkdtemp(join(tmpdir(), "zepplens-serve-")), "ZeppLens");
  return {
    backupDirectory: join(root, "backups"),
    database: join(root, "zepplens.sqlite3"),
    databaseLock: join(root, "database.lock"),
    root,
  };
}

function freePort(): number {
  const probe = Bun.serve({ fetch: () => new Response(), hostname: "127.0.0.1", port: 0 });
  const { port } = probe;
  probe.stop(true);
  if (port === undefined) throw new Error("No free port");
  return port;
}

describe("serveArchive", () => {
  test("a busy port fails before any archive file is created", async () => {
    const paths = await archivePaths();
    const occupant = Bun.serve({ fetch: () => new Response(), hostname: "127.0.0.1", port: 0 });
    const port = occupant.port;
    if (port === undefined) throw new Error("No occupied port");
    try {
      const serving = serveArchive({
        onReady: async () => undefined,
        paths,
        signal: new AbortController().signal,
        startServer: (query) => startDashboardServer({ html: "<main></main>", port, query }),
      });
      await expect(serving).rejects.toBeInstanceOf(DashboardServerError);
      expect(await Bun.file(paths.database).exists()).toBe(false);
      expect(await Bun.file(paths.databaseLock).exists()).toBe(false);
      expect(await Bun.file(archiveReaderLockPath(paths)).exists()).toBe(false);
    } finally {
      occupant.stop(true);
    }
  });

  test("serves a new archive and keeps restore out until it stops", async () => {
    const paths = await archivePaths();
    const port = freePort();
    const shutdown = new AbortController();
    const ready = Promise.withResolvers<void>();
    const serving = serveArchive({
      onReady: async () => ready.resolve(),
      paths,
      signal: shutdown.signal,
      startServer: (query) => startDashboardServer({ html: "<main></main>", port, query }),
    });
    await ready.promise;

    const response = await fetch(`http://127.0.0.1:${port}/api/v1/status`);
    expect(response.status).toBe(200);
    expect(await Bun.file(paths.database).exists()).toBe(true);
    await expect(
      new ArchiveRestoreLock(paths).runExclusive(async () => "restored"),
    ).rejects.toBeInstanceOf(ArchiveInUseError);

    shutdown.abort();
    await serving;
    await expect(fetch(`http://127.0.0.1:${port}/api/v1/status`)).rejects.toThrow();
    await expect(new ArchiveRestoreLock(paths).runExclusive(async () => "restored")).resolves.toBe(
      "restored",
    );
  });

  test("refuses to start while a restore holds the archive and frees the port", async () => {
    const paths = await archivePaths();
    const port = freePort();
    let ready = false;
    await new FileArchiveReaderLock(archiveReaderLockPath(paths)).runExclusive(async () => {
      await expect(
        serveArchive({
          onReady: async () => {
            ready = true;
          },
          paths,
          signal: new AbortController().signal,
          startServer: (query) => startDashboardServer({ html: "<main></main>", port, query }),
        }),
      ).rejects.toBeInstanceOf(ArchiveRestoreInProgressError);
    });
    expect(ready).toBe(false);
    expect(await Bun.file(paths.database).exists()).toBe(false);
    const rebound = Bun.serve({ fetch: () => new Response(), hostname: "127.0.0.1", port });
    rebound.stop(true);
  });
});
