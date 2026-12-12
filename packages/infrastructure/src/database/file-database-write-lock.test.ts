import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseLockError, FileDatabaseWriteLock } from "./file-database-write-lock";

describe("FileDatabaseWriteLock", () => {
  test("rejects a concurrent writer and releases after completion", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-database-lock-"));
    const path = join(directory, "database.lock");
    const first = new FileDatabaseWriteLock(path);
    const second = new FileDatabaseWriteLock(path);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const pending = first.runExclusive(async () => {
      entered.resolve();
      await release.promise;
    });
    await entered.promise;

    await expect(second.runExclusive(async () => undefined)).rejects.toBeInstanceOf(
      DatabaseLockError,
    );
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
    release.resolve();
    await pending;
    await expect(second.runExclusive(async () => "available")).resolves.toBe("available");
  });

  test("recovers when a previous process connection closes without releasing explicitly", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-database-lock-"));
    const path = join(directory, "database.lock");
    const abandoned = new Database(path, { create: true, strict: true });
    abandoned.exec(
      "CREATE TABLE coordination_lock (id INTEGER PRIMARY KEY) STRICT; BEGIN IMMEDIATE;",
    );
    abandoned.close();

    await expect(
      new FileDatabaseWriteLock(path).runExclusive(async () => "recovered"),
    ).resolves.toBe("recovered");
  });
});
