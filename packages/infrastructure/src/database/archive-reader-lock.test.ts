import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ArchiveInUseError,
  ArchiveRestoreInProgressError,
  ArchiveRestoreLock,
  archiveReaderLockPath,
  FileArchiveReaderLock,
  registerArchiveReader,
} from "./archive-reader-lock";
import { DatabaseLockError, FileDatabaseWriteLock } from "./file-database-write-lock";
import { applyMigrations } from "./migrations";
import { InterruptedRestoreError } from "./snapshots";

const holderScript = join(import.meta.dir, "fixtures", "archive-reader-holder.ts");

async function lockPath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "zepplens-reader-lock-"));
  return join(directory, "archive-readers.lock");
}

async function spawnReader(path: string) {
  const reader = Bun.spawn([process.execPath, holderScript, path], {
    stderr: "pipe",
    stdout: "pipe",
  });
  const stdout = reader.stdout.getReader();
  const { value } = await stdout.read();
  stdout.releaseLock();
  expect(new TextDecoder().decode(value)).toBe("registered\n");
  return reader;
}

describe("FileArchiveReaderLock", () => {
  test("refuses exclusive access while a reader is registered and allows it after release", async () => {
    const path = await lockPath();
    const lock = new FileArchiveReaderLock(path);
    const first = await lock.acquireShared();
    const second = await new FileArchiveReaderLock(path).acquireShared();

    await expect(lock.runExclusive(async () => "restored")).rejects.toBeInstanceOf(
      ArchiveInUseError,
    );
    first.release();
    await expect(lock.runExclusive(async () => "restored")).rejects.toBeInstanceOf(
      ArchiveInUseError,
    );
    second[Symbol.dispose]();
    await expect(lock.runExclusive(async () => "restored")).resolves.toBe("restored");
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  test("refuses new readers while exclusive access is held", async () => {
    const path = await lockPath();
    const lock = new FileArchiveReaderLock(path);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const pending = lock.runExclusive(async () => {
      entered.resolve();
      await release.promise;
    });
    await entered.promise;

    const refused = new FileArchiveReaderLock(path).acquireShared();
    await expect(refused).rejects.toBeInstanceOf(ArchiveRestoreInProgressError);
    await expect(refused).rejects.toBeInstanceOf(DatabaseLockError);
    release.resolve();
    await pending;
    using registration = await lock.acquireShared();
    expect(registration).toBeDefined();
  });

  test("a failed exclusive attempt does not block later readers", async () => {
    const path = await lockPath();
    const lock = new FileArchiveReaderLock(path);
    using first = await lock.acquireShared();
    await expect(lock.runExclusive(async () => undefined)).rejects.toBeInstanceOf(
      ArchiveInUseError,
    );
    using second = await lock.acquireShared();
    expect([first, second]).toHaveLength(2);
  });

  test("a reader in another process blocks exclusive access until it is killed", async () => {
    const path = await lockPath();
    const reader = await spawnReader(path);
    try {
      await expect(
        new FileArchiveReaderLock(path).runExclusive(async () => undefined),
      ).rejects.toBeInstanceOf(ArchiveInUseError);
      await expect(
        new FileArchiveReaderLock(path).acquireShared().then((registration) => {
          registration.release();
          return "shared";
        }),
      ).resolves.toBe("shared");
    } finally {
      reader.kill("SIGKILL");
      await reader.exited;
    }
    expect(reader.signalCode).toBe("SIGKILL");

    await expect(
      new FileArchiveReaderLock(path).runExclusive(async () => "restored"),
    ).resolves.toBe("restored");
  });

  test("an exclusive holder refuses a reader in another process", async () => {
    const path = await lockPath();
    await new FileArchiveReaderLock(path).runExclusive(async () => {
      const reader = Bun.spawn([process.execPath, holderScript, path], {
        stderr: "pipe",
        stdout: "pipe",
      });
      expect(await reader.exited).not.toBe(0);
      expect(await new Response(reader.stderr).text()).toContain(
        "A database restore is in progress",
      );
    });
  });
});

describe("ArchiveRestoreLock", () => {
  test("takes the write lock and the reader lock together", async () => {
    const root = await mkdtemp(join(tmpdir(), "zepplens-restore-lock-"));
    const paths = { databaseLock: join(root, "database.lock"), root };
    const restore = new ArchiveRestoreLock(paths);

    const reader = await new FileArchiveReaderLock(archiveReaderLockPath(paths)).acquireShared();
    let ran = false;
    await expect(
      restore.runExclusive(async () => {
        ran = true;
      }),
    ).rejects.toThrow("Stop zepplens serve and zepplens mcp before restoring");
    expect(ran).toBe(false);
    await expect(
      new FileDatabaseWriteLock(paths.databaseLock).runExclusive(async () => "write lock free"),
    ).resolves.toBe("write lock free");
    reader.release();

    await restore.runExclusive(async () => {
      await expect(
        new FileDatabaseWriteLock(paths.databaseLock).runExclusive(async () => undefined),
      ).rejects.toBeInstanceOf(DatabaseLockError);
      await expect(
        new FileArchiveReaderLock(archiveReaderLockPath(paths)).acquireShared(),
      ).rejects.toBeInstanceOf(ArchiveRestoreInProgressError);
    });
  });

  test("lets sync-style writers run while a reader is registered", async () => {
    const root = await mkdtemp(join(tmpdir(), "zepplens-restore-lock-"));
    const paths = { databaseLock: join(root, "database.lock"), root };
    using reader = await new FileArchiveReaderLock(archiveReaderLockPath(paths)).acquireShared();
    await expect(
      new FileDatabaseWriteLock(paths.databaseLock).runExclusive(async () => "synced"),
    ).resolves.toBe("synced");
    expect(reader).toBeDefined();
  });
});

describe("registerArchiveReader", () => {
  const restoreId = "0b7e9f5c-1d2e-4f3a-8b9c-0d1e2f3a4b5c";

  async function archivePaths() {
    const root = await mkdtemp(join(tmpdir(), "zepplens-one-shot-reader-"));
    return {
      database: join(root, "zepplens.sqlite3"),
      databaseLock: join(root, "database.lock"),
      root,
    };
  }

  function createArchive(path: string): void {
    using database = new Database(path, { create: true, strict: true });
    applyMigrations(database);
  }

  test("creates nothing when there is no archive to read", async () => {
    const paths = await archivePaths();
    await rm(paths.root, { recursive: true });

    expect(await registerArchiveReader(paths)).toBeNull();
    expect(await Bun.file(paths.root).exists()).toBe(false);
  });

  test("keeps a restore out while registered and fails fast while a restore runs", async () => {
    const paths = await archivePaths();
    createArchive(paths.database);
    const restore = new ArchiveRestoreLock(paths);
    const first = await registerArchiveReader(paths);
    const second = await registerArchiveReader(paths);

    await expect(restore.runExclusive(async () => "restored")).rejects.toBeInstanceOf(
      ArchiveInUseError,
    );
    await expect(
      new FileDatabaseWriteLock(paths.databaseLock).runExclusive(async () => "synced"),
    ).resolves.toBe("synced");
    expect(first).not.toBeNull();
    first?.release();
    second?.[Symbol.dispose]();

    await restore.runExclusive(async () => {
      const refused = registerArchiveReader(paths);
      await expect(refused).rejects.toBeInstanceOf(ArchiveRestoreInProgressError);
      await expect(refused).rejects.toThrow("A database restore is in progress");
    });
    using after = await registerArchiveReader(paths);
    expect(after).not.toBeNull();
  });

  test("does not need the write lock when no restore was interrupted", async () => {
    const paths = await archivePaths();
    createArchive(paths.database);
    await new FileDatabaseWriteLock(paths.databaseLock).runExclusive(async () => {
      using registration = await registerArchiveReader(paths);
      expect(registration).not.toBeNull();
    });
  });

  test("puts back an archive a killed restore moved aside", async () => {
    const paths = await archivePaths();
    createArchive(`${paths.database}.${restoreId}.rollback`);

    using registration = await registerArchiveReader(paths);

    expect(registration).not.toBeNull();
    expect(await Bun.file(paths.database).exists()).toBe(true);
    expect((await readdir(paths.root)).filter((name) => name.includes(".rollback"))).toEqual([]);
  });

  test("refuses leftovers it cannot undo safely without keeping its registration", async () => {
    const paths = await archivePaths();
    createArchive(paths.database);
    createArchive(`${paths.database}.${restoreId}.rollback`);

    await expect(registerArchiveReader(paths)).rejects.toBeInstanceOf(InterruptedRestoreError);
    await expect(
      new ArchiveRestoreLock(paths).runExclusive(async () => "restore can run"),
    ).resolves.toBe("restore can run");
  });
});
