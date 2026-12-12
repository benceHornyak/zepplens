import { describe, expect, test } from "bun:test";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AuthenticationLockError,
  FileAuthenticationWriteLock,
} from "./file-authentication-write-lock";

describe("FileAuthenticationWriteLock", () => {
  test("serializes authentication writes across lock instances", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-auth-lock-"));
    const path = join(directory, "auth.lock");
    const first = new FileAuthenticationWriteLock(path);
    const second = new FileAuthenticationWriteLock(path);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();

    const pending = first.runExclusive(async () => {
      entered.resolve();
      await release.promise;
    });
    await entered.promise;

    await expect(second.runExclusive(async () => undefined)).rejects.toBeInstanceOf(
      AuthenticationLockError,
    );
    if (process.platform !== "win32") {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }

    release.resolve();
    await pending;
    await expect(second.runExclusive(async () => "available")).resolves.toBe("available");
  });

  test("releases the lock when the operation fails", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-auth-lock-"));
    const lock = new FileAuthenticationWriteLock(join(directory, "auth.lock"));

    await expect(
      lock.runExclusive(async () => {
        throw new Error("operation failed");
      }),
    ).rejects.toThrow("operation failed");
    await expect(lock.runExclusive(async () => "recovered")).resolves.toBe("recovered");
  });
});
