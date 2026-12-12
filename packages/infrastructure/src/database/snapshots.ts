import { Database } from "bun:sqlite";
import { existsSync, readdirSync, renameSync, unlinkSync } from "node:fs";
import { mkdir, readFile, rename, stat, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { writeOwnerOnlyExclusive } from "../owner-only-file";
import { assertRestoreAccountCompatible } from "./archive-identity";
import { assertSupportedDatabaseSchema, currentSchemaVersion } from "./migrations";

const SNAPSHOT_FORMAT_VERSION = 1;
const RECORD_COUNT_TABLES = [
  "archive_identity",
  "coverage_intervals",
  "metric_points",
  "raw_records",
  "sync_cursors",
  "sync_runs",
  "workouts",
] as const;
// The live archive is the main file plus SQLite's WAL and shared-memory sidecars.
const DATABASE_FILE_SUFFIXES = ["", "-wal", "-shm"] as const;
const DATABASE_IN_USE_MESSAGE =
  "The database is in use by another process; stop zepplens serve and mcp before restoring";

type SnapshotReason = "manual" | "pre_migration" | "pre_restore";
type RecordCounts = Record<Exclude<(typeof RECORD_COUNT_TABLES)[number], "workouts">, number> & {
  workouts?: number;
};

export interface DatabaseSnapshotManifest {
  checksumSha256: string;
  createdAt: string;
  formatVersion: 1;
  reason: SnapshotReason;
  recordCounts: RecordCounts;
  schemaVersion: number;
}

export interface CreatedDatabaseSnapshot {
  databasePath: string;
  manifest: DatabaseSnapshotManifest;
  manifestPath: string;
}

export class DatabaseSnapshotError extends Error {
  /** A copy of the database that was current before a failed restore, when one was saved. */
  readonly rollbackPath: string | undefined;

  constructor(message: string, options: { cause?: unknown; rollbackPath?: string } = {}) {
    super(message, "cause" in options ? { cause: options.cause } : undefined);
    this.name = "DatabaseSnapshotError";
    this.rollbackPath = options.rollbackPath;
  }
}

export interface RestoredDatabaseSnapshot {
  /** The pre_restore snapshot, or the raw copy of a current database this build cannot read. */
  rollbackPath: string | null;
  rollbackSnapshot: CreatedDatabaseSnapshot | null;
}

interface CreateSnapshotOptions {
  id?: string;
  now?: () => Date;
  reason?: SnapshotReason;
}

interface RestoreSnapshotOptions {
  /** The logged-in Zepp account; without it the snapshot is compared with the current archive. */
  archiveAccountId?: string;
  /** Runs after the restored file is in place and verified; a throw rolls the restore back. */
  afterSwap?: () => void | Promise<void>;
  id?: string;
  now?: () => Date;
}

export async function createDatabaseSnapshot(
  database: Database,
  directory: string,
  options: CreateSnapshotOptions = {},
): Promise<CreatedDatabaseSnapshot> {
  assertSnapshotSchema(database);
  const now = (options.now ?? (() => new Date()))();
  const id = snapshotId(options.id, now);

  const bytes = database.serialize();
  const databasePath = join(directory, `zepplens-${id}.sqlite3`);
  const manifestPath = `${databasePath}.manifest.json`;
  const manifest: DatabaseSnapshotManifest = {
    checksumSha256: sha256(bytes),
    createdAt: now.toISOString(),
    formatVersion: SNAPSHOT_FORMAT_VERSION,
    reason: options.reason ?? "manual",
    recordCounts: readRecordCounts(database),
    schemaVersion: readSchemaVersion(database),
  };

  await mkdir(directory, { mode: 0o700, recursive: true });
  try {
    await writeOwnerOnlyExclusive(databasePath, bytes);
    await writeOwnerOnlyExclusive(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  } catch (error) {
    await unlink(databasePath).catch(() => undefined);
    await unlink(manifestPath).catch(() => undefined);
    throw error;
  }

  return { databasePath, manifest, manifestPath };
}

export async function inspectDatabaseSnapshot(
  databasePath: string,
): Promise<{ integrity: "ok"; manifest: DatabaseSnapshotManifest }> {
  const { manifest } = await readVerifiedSnapshot(databasePath);
  return { integrity: "ok", manifest };
}

export async function restoreDatabaseSnapshot(
  snapshotPath: string,
  targetPath: string,
  backupDirectory: string,
  options: RestoreSnapshotOptions = {},
): Promise<RestoredDatabaseSnapshot> {
  recoverInterruptedRestore(targetPath);
  const source = await readVerifiedSnapshot(snapshotPath);
  {
    using snapshot = openInMemoryCopy(source.bytes);
    assertRestoreAccountCompatible(snapshot, targetPath, options.archiveAccountId);
  }
  const current = await preserveCurrentDatabase(targetPath, backupDirectory, options);
  try {
    await swapInSnapshot(source, targetPath, current, options.afterSwap);
  } catch (error) {
    throw new DatabaseSnapshotError(
      error instanceof DatabaseSnapshotError
        ? error.message
        : "Database restore failed and the previous database was retained",
      { cause: error, ...(current.rollbackPath ? { rollbackPath: current.rollbackPath } : {}) },
    );
  }
  return { rollbackPath: current.rollbackPath, rollbackSnapshot: current.rollbackSnapshot };
}

interface VerifiedSnapshot {
  bytes: Uint8Array;
  manifest: DatabaseSnapshotManifest;
}

interface PreservedCurrentDatabase extends RestoredDatabaseSnapshot {
  /** A readable current database was checkpointed, so its WAL must still be empty at the swap. */
  checkpointed: boolean;
}

async function readVerifiedSnapshot(databasePath: string): Promise<VerifiedSnapshot> {
  const bytes = await readFile(databasePath).catch(() => {
    throw new DatabaseSnapshotError("Snapshot database could not be read");
  });
  const manifest = await readManifest(`${databasePath}.manifest.json`);
  if (sha256(bytes) !== manifest.checksumSha256) {
    throw new DatabaseSnapshotError("Snapshot checksum does not match its manifest");
  }

  using database = openInMemoryCopy(bytes);
  database.exec("PRAGMA foreign_keys = ON;");
  let integrity: string | undefined;
  try {
    integrity = database
      .query<{ integrity_check: string }, []>("PRAGMA integrity_check")
      .get()?.integrity_check;
  } catch {
    integrity = undefined;
  }
  if (integrity !== "ok") throw new DatabaseSnapshotError("Snapshot integrity check failed");
  assertSnapshotSchema(database);
  if (readSchemaVersion(database) !== manifest.schemaVersion) {
    throw new DatabaseSnapshotError("Snapshot schema version does not match its manifest");
  }
  if (!sameRecordCounts(readRecordCounts(database), manifest.recordCounts)) {
    throw new DatabaseSnapshotError("Snapshot record counts do not match its manifest");
  }
  return { bytes, manifest };
}

// Inspecting a private in-memory copy never creates -wal/-shm files next to the user's snapshot.
function openInMemoryCopy(bytes: Uint8Array): Database {
  const copy = new Uint8Array(bytes);
  // Header bytes 18-19 only select the journal mode; SQLite cannot open WAL-mode bytes in memory.
  if (copy[18] === 2 && copy[19] === 2) copy.fill(1, 18, 20);
  try {
    return Database.deserialize(copy, true);
  } catch {
    throw new DatabaseSnapshotError("Snapshot database could not be opened");
  }
}

// Saves the current database before it is replaced: a verified pre_restore snapshot when this
// build can read it, otherwise a raw copy of the main file and its sidecars. Either copy is made
// while holding SQLite's exclusive lock, which also proves no other connection has the file open.
async function preserveCurrentDatabase(
  targetPath: string,
  backupDirectory: string,
  options: RestoreSnapshotOptions,
): Promise<PreservedCurrentDatabase> {
  if (!(await fileExists(targetPath))) {
    if ((await fileSize(`${targetPath}-wal`)) === 0) {
      return { checkpointed: false, rollbackPath: null, rollbackSnapshot: null };
    }
    const preservedPath = await preserveRawDatabase(targetPath, backupDirectory, options);
    return { checkpointed: false, rollbackPath: `${preservedPath}-wal`, rollbackSnapshot: null };
  }
  // SQLite discards a -wal beside a page-less main file when it opens it, so an empty main
  // file is never opened: its bytes and sidecars are preserved raw like any unreadable archive.
  if ((await fileSize(targetPath)) === 0) {
    return await preserveUnreadableDatabase(targetPath, backupDirectory, options);
  }

  let database: Database;
  try {
    database = new Database(targetPath, { readwrite: true, strict: true });
  } catch (error) {
    if (isBusyError(error)) throw new DatabaseSnapshotError(DATABASE_IN_USE_MESSAGE);
    return await preserveUnreadableDatabase(targetPath, backupDirectory, options);
  }
  using current = database;
  try {
    // In WAL mode every open connection keeps a shared lock, so the first read in exclusive
    // locking mode fails at once while serve, mcp or any other process has the archive open.
    current.exec("PRAGMA busy_timeout = 0; PRAGMA locking_mode = EXCLUSIVE;");
    current.query("SELECT count(*) FROM sqlite_master").get();
  } catch (error) {
    if (isBusyError(error)) throw new DatabaseSnapshotError(DATABASE_IN_USE_MESSAGE);
    return await preserveUnreadableDatabase(targetPath, backupDirectory, options);
  }
  if (!isReadableDatabase(current)) {
    return await preserveUnreadableDatabase(targetPath, backupDirectory, options);
  }

  const checkpoint = current.query<{ busy: number }, []>("PRAGMA wal_checkpoint(TRUNCATE)").get();
  if (checkpoint?.busy !== 0) throw new DatabaseSnapshotError(DATABASE_IN_USE_MESSAGE);
  const rollbackSnapshot = await createDatabaseSnapshot(current, backupDirectory, {
    ...(options.id ? { id: options.id } : {}),
    ...(options.now ? { now: options.now } : {}),
    reason: "pre_restore",
  });
  return { checkpointed: true, rollbackPath: rollbackSnapshot.databasePath, rollbackSnapshot };
}

async function preserveUnreadableDatabase(
  targetPath: string,
  backupDirectory: string,
  options: RestoreSnapshotOptions,
): Promise<PreservedCurrentDatabase> {
  const rollbackPath = await preserveRawDatabase(targetPath, backupDirectory, options);
  return { checkpointed: false, rollbackPath, rollbackSnapshot: null };
}

async function preserveRawDatabase(
  targetPath: string,
  backupDirectory: string,
  options: RestoreSnapshotOptions,
): Promise<string> {
  const id = snapshotId(options.id, (options.now ?? (() => new Date()))());
  const preservedPath = join(backupDirectory, `zepplens-${id}-unreadable.sqlite3`);
  await mkdir(backupDirectory, { mode: 0o700, recursive: true });
  const written: string[] = [];
  try {
    for (const suffix of DATABASE_FILE_SUFFIXES) {
      const bytes = await readFileIfExists(`${targetPath}${suffix}`);
      if (!bytes) continue;
      await writeOwnerOnlyExclusive(`${preservedPath}${suffix}`, bytes);
      written.push(`${preservedPath}${suffix}`);
      if (sha256(await readFile(`${preservedPath}${suffix}`)) !== sha256(bytes)) {
        throw new Error("Preserved copy differs from the current database");
      }
    }
  } catch (error) {
    await Promise.all(written.map((path) => unlink(path).catch(() => undefined)));
    throw new DatabaseSnapshotError("The current database could not be preserved before restore", {
      cause: error,
    });
  }
  return preservedPath;
}

// Moves the current main file together with its -wal/-shm aside, so a WAL can never be applied
// to a main file it does not belong to, then verifies the restored file in place. Any failure
// removes the restored file and its sidecars and moves the previous files back.
async function swapInSnapshot(
  source: VerifiedSnapshot,
  targetPath: string,
  current: PreservedCurrentDatabase,
  afterSwap: RestoreSnapshotOptions["afterSwap"],
): Promise<void> {
  const stagedPath = `${targetPath}.${crypto.randomUUID()}.restore`;
  const displacedPath = `${targetPath}.${crypto.randomUUID()}.rollback`;
  await mkdir(dirname(targetPath), { mode: 0o700, recursive: true });
  await writeOwnerOnlyExclusive(stagedPath, source.bytes);
  const displaced: (typeof DATABASE_FILE_SUFFIXES)[number][] = [];
  let swapped = false;
  try {
    for (const suffix of DATABASE_FILE_SUFFIXES) {
      if (await renameIfExists(`${targetPath}${suffix}`, `${displacedPath}${suffix}`)) {
        displaced.push(suffix);
      }
    }
    if (current.checkpointed && (await fileSize(`${displacedPath}-wal`)) > 0) {
      throw new DatabaseSnapshotError(DATABASE_IN_USE_MESSAGE);
    }
    await rename(stagedPath, targetPath);
    swapped = true;
    {
      using restored = openRestoredDatabase(targetPath);
      assertDatabaseMatches(restored, source.manifest);
    }
    await afterSwap?.();
  } catch (error) {
    await unlink(stagedPath).catch(() => undefined);
    try {
      if (swapped) {
        for (const suffix of DATABASE_FILE_SUFFIXES) await unlinkIfExists(`${targetPath}${suffix}`);
      }
      for (const suffix of displaced) {
        await rename(`${displacedPath}${suffix}`, `${targetPath}${suffix}`);
      }
    } catch (rollbackError) {
      throw new DatabaseSnapshotError(
        "Database restore failed and the previous database could not be put back",
        { cause: new AggregateError([error, rollbackError]) },
      );
    }
    throw error;
  }
  for (const suffix of displaced) await unlink(`${displacedPath}${suffix}`).catch(() => undefined);
}

// swapInSnapshot names its staged copy `<archive>.<uuid>.restore` and the files it moves aside
// `<archive>.<uuid>.rollback`, `-wal` and `-shm`. Only a restore that never finished leaves them.
const RESTORE_LEFTOVER =
  /^\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(restore|rollback(?:-wal|-shm)?)$/;

export class InterruptedRestoreError extends DatabaseSnapshotError {
  constructor(targetPath: string, displacedPaths: readonly string[]) {
    super(
      `An interrupted restore left the previous archive at ${displacedPaths.join(", ")}; stop ZeppLens, then either move it (with any -wal and -shm files beside it) back to ${targetPath} in place of that file and its -wal and -shm files, or delete it to keep the current archive`,
    );
    this.name = "InterruptedRestoreError";
  }
}

/** The staged copies and moved-aside archive files a restore that never finished left behind. */
export function findInterruptedRestoreFiles(targetPath: string): string[] {
  const name = basename(targetPath);
  let names: string[];
  try {
    names = readdirSync(dirname(targetPath));
  } catch (error) {
    if (isNotFound(error)) return [];
    throw error;
  }
  return names
    .filter((entry) => entry.startsWith(name) && RESTORE_LEFTOVER.test(entry.slice(name.length)))
    .sort()
    .map((entry) => join(dirname(targetPath), entry));
}

/**
 * Refuses to read the archive while an interrupted restore has the previous archive moved aside:
 * the file at the archive path is then missing, or a restored copy the restore never confirmed.
 */
export function assertNoInterruptedRestore(targetPath: string): void {
  const displaced = displacedArchives(findInterruptedRestoreFiles(targetPath));
  if (displaced.size > 0) throw new InterruptedRestoreError(targetPath, [...displaced.keys()]);
}

/**
 * Undoes what a killed restore left behind, only where the previous state is certain: staged
 * copies are deleted (the snapshot they copy is untouched), and one moved-aside archive is moved
 * back when nothing at all is left at the archive path, which only happens after the restore moved
 * the archive aside and before its copy went in (or after its rollback removed that copy). In
 * every other case a restored copy, or a file created after the crash, may be at the archive path,
 * so this refuses and names the files rather than choosing for the user.
 * The caller must hold the database write lock, and no restore may be running.
 */
export function recoverInterruptedRestore(targetPath: string): void {
  const leftovers = findInterruptedRestoreFiles(targetPath);
  const displaced = displacedArchives(leftovers);
  if (displaced.size > 0) {
    const [[displacedPath, suffixes] = ["", []]] = displaced;
    const targetIsEmpty = DATABASE_FILE_SUFFIXES.every(
      (suffix) => !existsSync(`${targetPath}${suffix}`),
    );
    if (displaced.size !== 1 || !suffixes.includes("") || !targetIsEmpty) {
      throw new InterruptedRestoreError(targetPath, [...displaced.keys()]);
    }
    // The main file goes back first and the last sidecar last, so readers, which refuse while any
    // moved-aside file remains, never open a main file whose WAL is not back beside it yet.
    for (const suffix of DATABASE_FILE_SUFFIXES) {
      if (suffixes.includes(suffix))
        renameSync(`${displacedPath}${suffix}`, `${targetPath}${suffix}`);
    }
  }
  for (const path of leftovers.filter((leftover) => leftover.endsWith(".restore"))) {
    try {
      unlinkSync(path);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }
}

function displacedArchives(
  leftovers: readonly string[],
): Map<string, (typeof DATABASE_FILE_SUFFIXES)[number][]> {
  const displaced = new Map<string, (typeof DATABASE_FILE_SUFFIXES)[number][]>();
  for (const path of leftovers) {
    const suffix = DATABASE_FILE_SUFFIXES.find((candidate) =>
      path.endsWith(`.rollback${candidate}`),
    );
    if (suffix === undefined) continue;
    const displacedPath = path.slice(0, path.length - suffix.length);
    displaced.set(displacedPath, [...(displaced.get(displacedPath) ?? []), suffix]);
  }
  return displaced;
}

function readRecordCounts(database: Database): RecordCounts {
  return Object.fromEntries(
    RECORD_COUNT_TABLES.filter(
      (table) =>
        table !== "workouts" ||
        database.query("SELECT name FROM sqlite_master WHERE name='workouts'").get() !== null,
    ).map((table) => {
      const exists = database
        .query<{ count: number }, [string]>(
          "SELECT count(*) AS count FROM sqlite_master WHERE type = 'table' AND name = ?",
        )
        .get(table)?.count;
      const count = exists
        ? database.query<{ count: number }, []>(`SELECT count(*) AS count FROM ${table}`).get()
            ?.count
        : 0;
      return [table, count ?? 0];
    }),
  ) as RecordCounts;
}

function readSchemaVersion(database: Database): number {
  return (
    database.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0
  );
}

function openRestoredDatabase(path: string): Database {
  try {
    const database = new Database(path, { readwrite: true, strict: true });
    database.exec("PRAGMA query_only = ON; PRAGMA foreign_keys = ON;");
    return database;
  } catch {
    throw new DatabaseSnapshotError("Restored database could not be opened");
  }
}

function isReadableDatabase(database: Database): boolean {
  try {
    const integrity = database
      .query<{ integrity_check: string }, []>("PRAGMA integrity_check")
      .get()?.integrity_check;
    assertSupportedDatabaseSchema(database);
    return integrity === "ok";
  } catch {
    return false;
  }
}

function assertDatabaseMatches(database: Database, expected: DatabaseSnapshotManifest): void {
  const integrity = database
    .query<{ integrity_check: string }, []>("PRAGMA integrity_check")
    .get()?.integrity_check;
  if (integrity !== "ok") throw new DatabaseSnapshotError("Database integrity check failed");
  assertSnapshotSchema(database);
  if (readSchemaVersion(database) !== expected.schemaVersion) {
    throw new DatabaseSnapshotError("Restored schema version does not match the snapshot");
  }
  if (!sameRecordCounts(readRecordCounts(database), expected.recordCounts)) {
    throw new DatabaseSnapshotError("Restored record counts do not match the snapshot");
  }
}

async function readManifest(path: string): Promise<DatabaseSnapshotManifest> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw new DatabaseSnapshotError("Snapshot manifest could not be read");
  }
  if (!isValidManifest(value)) throw new DatabaseSnapshotError("Snapshot manifest is invalid");
  return value;
}

function isValidManifest(value: unknown): value is DatabaseSnapshotManifest {
  if (
    !isRecord(value) ||
    Object.keys(value).sort().join(",") !==
      "checksumSha256,createdAt,formatVersion,reason,recordCounts,schemaVersion"
  )
    return false;
  const recordCounts = value.recordCounts;
  if (
    value.formatVersion !== SNAPSHOT_FORMAT_VERSION ||
    !/^[a-f0-9]{64}$/.test(String(value.checksumSha256)) ||
    typeof value.createdAt !== "string" ||
    !isIsoTimestamp(value.createdAt) ||
    !["manual", "pre_migration", "pre_restore"].includes(String(value.reason)) ||
    !Number.isSafeInteger(value.schemaVersion) ||
    Number(value.schemaVersion) < 0 ||
    Number(value.schemaVersion) > currentSchemaVersion ||
    !isRecord(recordCounts) ||
    Object.keys(recordCounts).sort().join(",") !==
      RECORD_COUNT_TABLES.filter(
        (table) => table !== "workouts" || Number(value.schemaVersion) >= 5,
      )
        .sort()
        .join(",")
  )
    return false;
  return RECORD_COUNT_TABLES.filter(
    (table) => table !== "workouts" || Number(value.schemaVersion) >= 5,
  ).every((table) => Number.isSafeInteger(recordCounts[table]) && Number(recordCounts[table]) >= 0);
}

function assertSnapshotSchema(database: Database): void {
  try {
    assertSupportedDatabaseSchema(database);
  } catch {
    throw new DatabaseSnapshotError("Snapshot schema is not supported by this build");
  }
}

function isIsoTimestamp(value: string): boolean {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

async function fileSize(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch (error) {
    if (isNotFound(error)) return 0;
    throw error;
  }
}

async function readFileIfExists(path: string): Promise<Uint8Array | null> {
  try {
    return await readFile(path);
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

async function renameIfExists(from: string, to: string): Promise<boolean> {
  try {
    await rename(from, to);
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

async function unlinkIfExists(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
}

function isNotFound(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}

function isBusyError(error: unknown): boolean {
  return (
    isRecord(error) &&
    typeof error.code === "string" &&
    (error.code.startsWith("SQLITE_BUSY") || error.code.startsWith("SQLITE_LOCKED"))
  );
}

function sameRecordCounts(actual: RecordCounts, expected: RecordCounts): boolean {
  return RECORD_COUNT_TABLES.every((table) => actual[table] === expected[table]);
}

function sha256(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

function snapshotId(id: string | undefined, now: Date): string {
  const value = id ?? `${toFileTimestamp(now)}-${crypto.randomUUID()}`;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value)) {
    throw new DatabaseSnapshotError("Snapshot identifier is invalid");
  }
  return value;
}

function toFileTimestamp(date: Date): string {
  return date.toISOString().replaceAll(":", "-");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
