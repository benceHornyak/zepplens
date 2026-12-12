import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ArchiveAccountMismatchError,
  ArchiveAccountUnverifiedError,
  assertArchiveAccountCompatible,
  assertRestoreAccountCompatible,
  bindArchiveAccount,
  fingerprintMatchesAccount,
  readArchiveFingerprint,
} from "./archive-identity";
import { applyMigrations } from "./migrations";
import { createDatabaseSnapshot, restoreDatabaseSnapshot } from "./snapshots";

const temporaryDirectories: string[] = [];
const versionTwoFingerprints = new Map<string, string>();

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "zepplens-identity-"));
  temporaryDirectories.push(path);
  return path;
}

function versionOneFingerprint(accountId: string): string {
  return new Bun.CryptoHasher("sha256").update(`zepplens-account\0${accountId}`).digest("hex");
}

function versionTwoFingerprint(accountId: string): string {
  const cached = versionTwoFingerprints.get(accountId);
  if (cached) return cached;
  using database = new Database(":memory:", { strict: true });
  applyMigrations(database);
  bindArchiveAccount(database, accountId);
  const fingerprint = readArchiveFingerprint(database);
  if (!fingerprint) throw new Error("fingerprint was not stored");
  versionTwoFingerprints.set(accountId, fingerprint);
  return fingerprint;
}

function insertHealthData(database: Database): void {
  database.run(
    `INSERT INTO metric_points
      (metric_key, observed_at, state, value_real, unit)
     VALUES ('steps', '2026-09-01T00:00:00.000Z', 'observed', 1, 'count')`,
  );
}

// Mirrors the restore, which checks the account of the verified in-memory snapshot copy.
async function openSnapshotInMemory(path: string): Promise<Database> {
  const bytes = await Bun.file(path).bytes();
  if (bytes[18] === 2 && bytes[19] === 2) bytes.fill(1, 18, 20);
  return Database.deserialize(bytes, true);
}

type Identity = { fingerprint: string | null; healthData?: boolean };

function writeArchive(path: string, identity: Identity, marker: string): void {
  using database = new Database(path, { create: true, strict: true });
  applyMigrations(database);
  if (identity.fingerprint) {
    database.run("INSERT INTO archive_identity (singleton, account_fingerprint) VALUES (1, ?)", [
      identity.fingerprint,
    ]);
  }
  if (identity.healthData) insertHealthData(database);
  database.run(
    "INSERT INTO sync_runs (id, source, started_at, status) VALUES (?, 'zepp', '2026-09-01T00:00:00.000Z', 'running')",
    [marker],
  );
  database.exec("PRAGMA journal_mode = WAL;");
}

async function restoreScenario(options: {
  current: Identity | "absent";
  loggedInAccountId?: string;
  snapshot: Identity;
}): Promise<{
  backupsAfter: number;
  backupsBefore: number;
  error: unknown;
  marker: string | null;
}> {
  const directory = await temporaryDirectory();
  const backups = join(directory, "backups");
  const targetPath = join(directory, "zepplens.sqlite3");
  const sourcePath = join(directory, "source.sqlite3");
  writeArchive(sourcePath, options.snapshot, "snapshot");
  let snapshotPath: string;
  {
    using source = new Database(sourcePath, { strict: true });
    snapshotPath = (await createDatabaseSnapshot(source, join(directory, "snapshots"), { id: "s" }))
      .databasePath;
  }
  if (options.current !== "absent") writeArchive(targetPath, options.current, "current");
  const countBackups = async () => (await readdir(backups).catch(() => [])).length;
  const backupsBefore = await countBackups();
  let error: unknown = null;
  try {
    await restoreDatabaseSnapshot(snapshotPath, targetPath, backups, {
      ...(options.loggedInAccountId ? { archiveAccountId: options.loggedInAccountId } : {}),
    });
  } catch (caught) {
    error = caught;
  }
  let marker: string | null = null;
  if (await Bun.file(targetPath).exists()) {
    using result = new Database(targetPath, { readwrite: true, strict: true });
    marker = result.query<{ id: string }, []>("SELECT id FROM sync_runs").get()?.id ?? null;
  }
  return { backupsAfter: await countBackups(), backupsBefore, error, marker };
}

describe("archive account identity", () => {
  test("binds one account with a versioned slow fingerprint and rejects another account", () => {
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);

    bindArchiveAccount(database, "123456");
    bindArchiveAccount(database, "123456");

    const stored = readArchiveFingerprint(database);
    expect(stored).toMatch(/^zl2:[A-Za-z0-9_-]{60}$/);
    expect(stored).not.toContain("123456");
    expect(stored).not.toBe(versionOneFingerprint("123456"));
    expect(stored).toBe(versionTwoFingerprint("123456"));
    expect(() => assertArchiveAccountCompatible(database, "654321")).toThrow(
      ArchiveAccountMismatchError,
    );
    expect(() => bindArchiveAccount(database, "654321")).toThrow(ArchiveAccountMismatchError);
    expect(readArchiveFingerprint(database)).toBe(stored);
  });

  test("lets the first account adopt an unbound archive that already holds health data", () => {
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    insertHealthData(database);

    expect(() => assertArchiveAccountCompatible(database, "123456")).not.toThrow();
    bindArchiveAccount(database, "123456");
    expect(() => assertArchiveAccountCompatible(database, "123456")).not.toThrow();
    expect(() => assertArchiveAccountCompatible(database, "654321")).toThrow(
      ArchiveAccountMismatchError,
    );
    expect(() => bindArchiveAccount(database, "654321")).toThrow(ArchiveAccountMismatchError);
  });

  test("lets a pre-identity schema pass the account check before it is migrated", () => {
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database, { migrations: [] });
    expect(readArchiveFingerprint(database)).toBeNull();
    expect(() => assertArchiveAccountCompatible(database, "123456")).not.toThrow();
  });

  test("accepts a version 1 fingerprint and rewrites it to version 2 only when binding", () => {
    using database = new Database(":memory:", { strict: true });
    applyMigrations(database);
    database.run("INSERT INTO archive_identity (singleton, account_fingerprint) VALUES (1, ?)", [
      versionOneFingerprint("123456"),
    ]);

    assertArchiveAccountCompatible(database, "123456");
    expect(readArchiveFingerprint(database)).toBe(versionOneFingerprint("123456"));
    expect(() => assertArchiveAccountCompatible(database, "654321")).toThrow(
      ArchiveAccountMismatchError,
    );
    expect(() => bindArchiveAccount(database, "654321")).toThrow(ArchiveAccountMismatchError);
    expect(readArchiveFingerprint(database)).toBe(versionOneFingerprint("123456"));

    bindArchiveAccount(database, "123456");
    expect(readArchiveFingerprint(database)).toBe(versionTwoFingerprint("123456"));
    expect(() => assertArchiveAccountCompatible(database, "654321")).toThrow(
      ArchiveAccountMismatchError,
    );
  });

  test("matches fingerprints of either version against an account id", () => {
    expect(fingerprintMatchesAccount(versionOneFingerprint("123456"), "123456")).toBe(true);
    expect(fingerprintMatchesAccount(versionOneFingerprint("123456"), "654321")).toBe(false);
    expect(fingerprintMatchesAccount(versionTwoFingerprint("123456"), "123456")).toBe(true);
    expect(fingerprintMatchesAccount(versionTwoFingerprint("123456"), "654321")).toBe(false);
    expect(fingerprintMatchesAccount("zl2:not-a-fingerprint", "123456")).toBe(false);
    expect(fingerprintMatchesAccount(versionOneFingerprint("abc"), "abc")).toBe(false);
  });
});

describe("restore account identity", () => {
  const owner = "123456";
  const other = "654321";
  const mismatch = "The snapshot belongs to a different Zepp account";

  async function expectRestored(options: Parameters<typeof restoreScenario>[0]): Promise<void> {
    const result = await restoreScenario(options);
    expect(result.error).toBeNull();
    expect(result.marker).toBe("snapshot");
  }

  async function expectRefused(
    options: Parameters<typeof restoreScenario>[0],
    error: typeof ArchiveAccountMismatchError,
    message: string,
  ): Promise<void> {
    const result = await restoreScenario(options);
    expect(result.error).toBeInstanceOf(error);
    expect((result.error as Error).message).toBe(message);
    expect(result.marker).toBe(options.current === "absent" ? null : "current");
    expect(result.backupsAfter).toBe(result.backupsBefore);
  }

  test("logged in: restores the account's own snapshot, either fingerprint version", async () => {
    await expectRestored({
      current: { fingerprint: versionTwoFingerprint(other) },
      loggedInAccountId: owner,
      snapshot: { fingerprint: versionTwoFingerprint(owner), healthData: true },
    });
    await expectRestored({
      current: { fingerprint: versionTwoFingerprint(owner) },
      loggedInAccountId: owner,
      snapshot: { fingerprint: versionOneFingerprint(owner), healthData: true },
    });
    await expectRestored({
      current: "absent",
      loggedInAccountId: owner,
      snapshot: { fingerprint: versionTwoFingerprint(owner) },
    });
  });

  test("logged in: refuses another account's snapshot, either fingerprint version", async () => {
    await expectRefused(
      {
        current: { fingerprint: versionTwoFingerprint(owner), healthData: true },
        loggedInAccountId: owner,
        snapshot: { fingerprint: versionTwoFingerprint(other), healthData: true },
      },
      ArchiveAccountMismatchError,
      mismatch,
    );
    await expectRefused(
      {
        current: { fingerprint: versionOneFingerprint(owner) },
        loggedInAccountId: owner,
        snapshot: { fingerprint: versionOneFingerprint(other) },
      },
      ArchiveAccountMismatchError,
      mismatch,
    );
    await expectRefused(
      {
        current: "absent",
        loggedInAccountId: owner,
        snapshot: { fingerprint: versionTwoFingerprint(other) },
      },
      ArchiveAccountMismatchError,
      mismatch,
    );
  });

  test("restores an unbound snapshot, which carries no account claim", async () => {
    await expectRestored({
      current: { fingerprint: versionTwoFingerprint(owner) },
      loggedInAccountId: owner,
      snapshot: { fingerprint: null, healthData: true },
    });
    await expectRestored({
      current: { fingerprint: versionTwoFingerprint(owner) },
      snapshot: { fingerprint: null, healthData: true },
    });
    await expectRestored({ current: "absent", snapshot: { fingerprint: null } });
  });

  test("logged out: compares the snapshot with the current archive's account", async () => {
    await expectRestored({
      current: { fingerprint: versionTwoFingerprint(owner), healthData: true },
      snapshot: { fingerprint: versionTwoFingerprint(owner), healthData: true },
    });
    await expectRestored({
      current: { fingerprint: versionOneFingerprint(owner) },
      snapshot: { fingerprint: versionOneFingerprint(owner) },
    });
    await expectRefused(
      {
        current: { fingerprint: versionTwoFingerprint(other), healthData: true },
        snapshot: { fingerprint: versionTwoFingerprint(owner), healthData: true },
      },
      ArchiveAccountMismatchError,
      mismatch,
    );
    await expectRefused(
      {
        current: { fingerprint: versionOneFingerprint(other) },
        snapshot: { fingerprint: versionOneFingerprint(owner) },
      },
      ArchiveAccountMismatchError,
      mismatch,
    );
  });

  test("logged out: restores a bound snapshot when no archive claims an account", async () => {
    await expectRestored({
      current: { fingerprint: null, healthData: true },
      snapshot: { fingerprint: versionTwoFingerprint(owner) },
    });
    await expectRestored({
      current: "absent",
      snapshot: { fingerprint: versionTwoFingerprint(owner) },
    });
  });

  test("logged out: refuses when fingerprint versions differ and cannot be compared", async () => {
    await expectRefused(
      {
        current: { fingerprint: versionTwoFingerprint(owner) },
        snapshot: { fingerprint: versionOneFingerprint(owner) },
      },
      ArchiveAccountUnverifiedError,
      "Log in to ZeppLens to confirm the snapshot's Zepp account before restoring it",
    );
  });

  test("logged out: reads the current account from WAL content without touching the archive", async () => {
    const directory = await temporaryDirectory();
    const snapshotSource = join(directory, "source.sqlite3");
    writeArchive(snapshotSource, { fingerprint: versionTwoFingerprint(owner) }, "snapshot");
    let snapshotPath: string;
    {
      using source = new Database(snapshotSource, { strict: true });
      snapshotPath = (
        await createDatabaseSnapshot(source, join(directory, "snapshots"), { id: "s" })
      ).databasePath;
    }
    using snapshot = await openSnapshotInMemory(snapshotPath);
    const targetPath = join(directory, "zepplens.sqlite3");
    writeArchive(targetPath, { fingerprint: null }, "current");
    const files = async () => (await readdir(directory)).sort();
    const sha = async (path: string) =>
      new Bun.CryptoHasher("sha256").update(await Bun.file(path).bytes()).digest("hex");

    const cleanFiles = await files();
    const cleanSha = await sha(targetPath);
    assertRestoreAccountCompatible(snapshot, targetPath, undefined);
    expect(await files()).toEqual(cleanFiles);
    expect(await sha(targetPath)).toBe(cleanSha);

    using writer = new Database(targetPath, { strict: true });
    writer.exec("PRAGMA wal_autocheckpoint = 0;");
    writer.run("INSERT INTO archive_identity (singleton, account_fingerprint) VALUES (1, ?)", [
      versionTwoFingerprint(other),
    ]);
    const hotSha = await sha(targetPath);
    expect(() => assertRestoreAccountCompatible(snapshot, targetPath, undefined)).toThrow(mismatch);
    expect(await sha(targetPath)).toBe(hotSha);

    const copyPath = join(directory, "copy.sqlite3");
    await copyFile(targetPath, copyPath);
    await copyFile(`${targetPath}-wal`, `${copyPath}-wal`);
    const copyShas = [await sha(copyPath), await sha(`${copyPath}-wal`)];
    expect(() => assertRestoreAccountCompatible(snapshot, copyPath, undefined)).toThrow(mismatch);
    expect([await sha(copyPath), await sha(`${copyPath}-wal`)]).toEqual(copyShas);
  });

  test("logged out: a current archive that is not a database claims no account", async () => {
    const directory = await temporaryDirectory();
    using snapshot = new Database(":memory:", { strict: true });
    applyMigrations(snapshot);
    bindArchiveAccount(snapshot, owner);
    const targetPath = join(directory, "zepplens.sqlite3");
    await Bun.write(targetPath, "not a database");
    const files = await readdir(directory);

    expect(() => assertRestoreAccountCompatible(snapshot, targetPath, undefined)).not.toThrow();
    expect(await readdir(directory)).toEqual(files);
    expect(await Bun.file(targetPath).text()).toBe("not a database");
  });

  // Bun opens databases without SQLITE_OPEN_URI. Only Apple's system SQLite enables URI
  // filenames anyway, so a "file:...?immutable=1" name cannot be opened on Linux or Windows.
  test("never opens a database by URI filename, which Linux and Windows builds do not support", async () => {
    const repositoryRoot = join(import.meta.dir, "../../../..");
    const offenders: string[] = [];
    for await (const path of new Bun.Glob("{apps,packages}/*/src/**/*.ts").scan(repositoryRoot)) {
      if (path.endsWith(".test.ts")) continue;
      const source = await Bun.file(join(repositoryRoot, path)).text();
      if (!source.includes("bun:sqlite")) continue;
      if (/pathToFileURL|["'`]file:|\?(immutable|mode|nolock|vfs|cache)=/.test(source)) {
        offenders.push(path);
      }
    }
    expect(offenders).toEqual([]);
  });
});
