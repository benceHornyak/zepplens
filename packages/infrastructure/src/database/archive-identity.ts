import { Database } from "bun:sqlite";
import { Buffer } from "node:buffer";
import { scryptSync, timingSafeEqual } from "node:crypto";
import { readFileSync, statSync } from "node:fs";

export class ArchiveAccountMismatchError extends Error {
  constructor(message = "The local archive belongs to a different Zepp account") {
    super(message);
    this.name = "ArchiveAccountMismatchError";
  }
}

// A restore refusal for snapshots whose account cannot be compared without the account id.
// It extends the mismatch error so every adapter that reports account refusals reports it too.
export class ArchiveAccountUnverifiedError extends ArchiveAccountMismatchError {
  constructor() {
    super("Log in to ZeppLens to confirm the snapshot's Zepp account before restoring it");
    this.name = "ArchiveAccountUnverifiedError";
  }
}

const snapshotMismatchMessage = "The snapshot belongs to a different Zepp account";

// v1: unsalted SHA-256 of "zepplens-account\0<id>" (64 hex chars); verified, never written.
// v2: "zl2:" + base64url(scrypt(id)). The salt is a fixed app-level context so one account has
// the same fingerprint in every archive and snapshot. scrypt N=2^17, r=8 (128 MiB) costs about
// 130 ms per guess, and 45 bytes keep the value at the 64 characters the schema requires.
const versionOnePattern = /^[a-f0-9]{64}$/;
const versionTwoPrefix = "zl2:";
const versionTwoSalt = "zepplens-archive-account-fingerprint-v2";
const versionTwoParameters = { maxmem: 256 * 1_024 * 1_024, N: 2 ** 17, p: 1, r: 8 };
const versionTwoBytes = 45;

export function readArchiveFingerprint(database: Database): string | null {
  if (!hasIdentityTable(database)) return null;
  return (
    database
      .query<{ accountFingerprint: string }, []>(
        "SELECT account_fingerprint AS accountFingerprint FROM archive_identity WHERE singleton = 1",
      )
      .get()?.accountFingerprint ?? null
  );
}

export function fingerprintMatchesAccount(fingerprint: string, accountId: string): boolean {
  if (!isValidAccountId(accountId)) return false;
  if (versionOnePattern.test(fingerprint)) {
    return constantTimeEqual(fingerprint, versionOneFingerprint(accountId));
  }
  if (fingerprint.startsWith(versionTwoPrefix)) {
    return constantTimeEqual(fingerprint, versionTwoFingerprint(accountId));
  }
  return false;
}

// An unbound archive makes no account claim. It only holds health data when it predates
// archive identity (or is restored from such a snapshot), because sync binds before writing,
// so the first account that binds adopts it.
export function assertArchiveAccountCompatible(database: Database, accountId: string): void {
  if (!isValidAccountId(accountId)) throw new ArchiveAccountMismatchError();
  const stored = readArchiveFingerprint(database);
  if (stored !== null && !fingerprintMatchesAccount(stored, accountId)) {
    throw new ArchiveAccountMismatchError();
  }
}

export function bindArchiveAccount(database: Database, accountId: string): void {
  if (!isValidAccountId(accountId)) throw new ArchiveAccountMismatchError();
  const stored = readArchiveFingerprint(database);
  if (stored === null) {
    const fingerprint = versionTwoFingerprint(accountId);
    database.run(
      "INSERT INTO archive_identity (singleton, account_fingerprint) VALUES (1, ?) ON CONFLICT (singleton) DO NOTHING",
      [fingerprint],
    );
    const bound = readArchiveFingerprint(database);
    if (bound === null || !constantTimeEqual(bound, fingerprint)) {
      throw new ArchiveAccountMismatchError();
    }
    return;
  }
  if (!fingerprintMatchesAccount(stored, accountId)) throw new ArchiveAccountMismatchError();
  if (!stored.startsWith(versionTwoPrefix)) {
    database.run(
      "UPDATE archive_identity SET account_fingerprint = ? WHERE singleton = 1 AND account_fingerprint = ?",
      [versionTwoFingerprint(accountId), stored],
    );
  }
}

// Refuses to restore a snapshot bound to another account. Logged in, the snapshot must belong to
// the logged-in account. Logged out, it must belong to the account of the current archive. An
// unbound snapshot, or a missing, unbound or corrupt current archive, claims no account. When the
// current account cannot be read or compared without the account id (fingerprint versions
// differ, or the current archive cannot be read), the user is asked to log in.
// The snapshot is the restore's verified in-memory copy, so its file is never opened again.
export function assertRestoreAccountCompatible(
  snapshot: Database,
  targetPath: string,
  accountId: string | undefined,
): void {
  const snapshotFingerprint = readArchiveFingerprint(snapshot);
  if (snapshotFingerprint === null) return;
  if (accountId !== undefined) {
    if (!fingerprintMatchesAccount(snapshotFingerprint, accountId)) {
      throw new ArchiveAccountMismatchError(snapshotMismatchMessage);
    }
    return;
  }
  const currentFingerprint = readCurrentFingerprint(targetPath);
  if (currentFingerprint === null) return;
  if (fingerprintVersion(snapshotFingerprint) !== fingerprintVersion(currentFingerprint)) {
    throw new ArchiveAccountUnverifiedError();
  }
  if (!constantTimeEqual(snapshotFingerprint, currentFingerprint)) {
    throw new ArchiveAccountMismatchError(snapshotMismatchMessage);
  }
}

// Reads the live archive without writing to it or checkpointing its WAL, and without SQLite URI
// filenames, which Bun's SQLite opens only on macOS. With WAL content a read-only connection sees
// it (it may add a -shm index but never checkpoints). Without WAL content the main file is
// complete, so an in-memory copy of it is exact and creates no -wal/-shm files beside it.
function readCurrentFingerprint(path: string): string | null {
  try {
    if (!fileExists(path)) return null;
    // An empty main file claims no account, and opening it would make SQLite discard the WAL.
    if (fileSize(path) === 0) return null;
    if (fileSize(`${path}-wal`) > 0) {
      using current = new Database(path, { readonly: true, strict: true });
      return readArchiveFingerprint(current);
    }
    using current = deserializeOrNull(readFileSync(path));
    return current ? readFingerprintOrNull(current) : null;
  } catch {
    throw new ArchiveAccountUnverifiedError();
  }
}

// Header bytes 18-19 only select the journal mode; SQLite cannot open WAL-mode bytes in memory.
function deserializeOrNull(bytes: Uint8Array): Database | null {
  if (bytes[18] === 2 && bytes[19] === 2) bytes.fill(1, 18, 20);
  try {
    return Database.deserialize(bytes, true);
  } catch {
    return null;
  }
}

function readFingerprintOrNull(database: Database): string | null {
  try {
    return readArchiveFingerprint(database);
  } catch {
    return null;
  }
}

function fileExists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

function fileSize(path: string): number {
  try {
    return statSync(path).size;
  } catch (error) {
    if (isNotFound(error)) return 0;
    throw error;
  }
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function fingerprintVersion(fingerprint: string): 1 | 2 | null {
  if (versionOnePattern.test(fingerprint)) return 1;
  if (fingerprint.startsWith(versionTwoPrefix)) return 2;
  return null;
}

function isValidAccountId(accountId: string): boolean {
  return /^\d{1,32}$/.test(accountId);
}

function versionOneFingerprint(accountId: string): string {
  return new Bun.CryptoHasher("sha256").update(`zepplens-account\0${accountId}`).digest("hex");
}

function versionTwoFingerprint(accountId: string): string {
  const key = scryptSync(accountId, versionTwoSalt, versionTwoBytes, versionTwoParameters);
  return `${versionTwoPrefix}${key.toString("base64url")}`;
}

function hasIdentityTable(database: Database): boolean {
  return (
    database
      .query<{ count: number }, []>(
        "SELECT count(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'archive_identity'",
      )
      .get()?.count === 1
  );
}

function constantTimeEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}
