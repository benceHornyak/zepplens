import { SQLiteError } from "bun:sqlite";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { AuthenticationError, LoginAttemptError, SyncCancelledError } from "@zepplens/application";
import { zepplensVersion } from "@zepplens/contracts";
import { DashboardServerError } from "@zepplens/http";
import {
  ArchiveAccountMismatchError,
  AuthenticationLockError,
  AuthMetadataInvalidError,
  DatabaseIntegrityError,
  DatabaseLockError,
  DatabaseMigrationError,
  type DatabaseMigrationErrorCode,
  DatabaseNotInitializedError,
  DatabaseSnapshotError,
  EncryptedSecretStoreError,
  exportHealthMetrics,
  HarCredentialError,
  type HealthExportFormat,
  type HealthExportResult,
  type SqliteHealthQuery,
  ZeppSyncError,
} from "@zepplens/infrastructure";

export type LoginCommand = "login" | "setup";

interface CliDependencies {
  execute(command: DataCommand, args: readonly string[]): Promise<void>;
  login(args: readonly string[], command: LoginCommand): Promise<void>;
  stderr(message: string): void;
  stdout(message: string): void;
}

export type DataCommand =
  | "sync"
  | "status"
  | "export"
  | "serve"
  | "mcp"
  | "backup"
  | "restore"
  | "diagnostics";

const dataCommands = new Set<DataCommand>([
  "sync",
  "status",
  "export",
  "serve",
  "mcp",
  "backup",
  "restore",
  "diagnostics",
]);

export class CliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliError";
  }
}

// Each landing point a newcomer can hit before connecting names the one next step.
export const noArchiveMessage =
  "No local archive yet. Run `zepplens setup --open` to connect your Zepp account, then `zepplens sync`.";
export const notConnectedMessage =
  "ZeppLens is not connected to a Zepp account yet. Run `zepplens setup --open` to connect, then `zepplens sync`.";
export const sessionRejectedMessage =
  "Your Zepp session expired or was rejected. Run `zepplens setup --open` with a fresh HAR, then sync again.";

const help = `ZeppLens — private, local-first Zepp health data

Usage:
  zepplens setup [--open | --credential-stdin [--open] | --har <path> | --check]
  zepplens setup (--har <path> | --check) --encrypted-store
  zepplens login [--credential-stdin | --har <path> | --check]
  zepplens login (--har <path> | --check) --encrypted-store
  zepplens sync [--json] [--encrypted-store] [--backfill-from <YYYY-MM-DD>] [--streams <all|daily|extended|workouts>]
  zepplens status [--json]
  zepplens export --from <YYYY-MM-DD> --to <YYYY-MM-DD> --format <json|csv> [--output <path>] [--include-workouts]
  zepplens serve [--open] [--port <port>] [--host <127.0.0.1|0.0.0.0>] [--api-token-stdin | --encrypted-store]
  zepplens mcp
  zepplens backup [--json]
  zepplens restore <snapshot> [--json]
  zepplens diagnostics [--json]
  zepplens version
  zepplens help

Setup checks the saved session first unless you supply a credential or file.
Use setup --credential-stdin --open to continue directly to guided sync.
Login opens a temporary loopback page in your system browser by default.
Use --credential-stdin to pipe one JSON line (accountId, accessToken, regionOrigin)
from a secret manager, or --har for a file. Zepp verifies credentials before saving.
--encrypted-store is an explicit headless fallback and reads one passphrase
line from piped standard input; it never activates automatically.
--api-token-stdin reads one bearer token line (>= 32 UTF-8 bytes) from piped
standard input to protect dashboard API routes.`;

export async function runCli(
  args: readonly string[],
  dependencies: CliDependencies,
): Promise<number> {
  const [command, ...commandArgs] = args;
  if (!command || command === "help" || command === "--help" || command === "-h") {
    dependencies.stdout(help);
    return 0;
  }
  if (command === "version" || command === "--version") {
    dependencies.stdout(`zepplens ${zepplensVersion}`);
    return 0;
  }
  if (command !== "login" && command !== "setup" && !isDataCommand(command)) {
    dependencies.stderr(`Unknown command: ${command}`);
    dependencies.stderr("Run zepplens help for usage.");
    return 2;
  }

  try {
    if (command === "login" || command === "setup") await dependencies.login(commandArgs, command);
    else await dependencies.execute(command, commandArgs);
    return 0;
  } catch (error) {
    dependencies.stderr(
      describeCommandFailure(error) ??
        "Command failed. Run zepplens diagnostics for more information.",
    );
    return 1;
  }
}

// Errors whose messages are written for users and never contain secrets or SQLite text.
const userFacingErrors = [
  CliError,
  ArchiveAccountMismatchError,
  AuthenticationError,
  AuthenticationLockError,
  DashboardServerError,
  DatabaseLockError,
  EncryptedSecretStoreError,
  HarCredentialError,
  LoginAttemptError,
  SyncCancelledError,
  ZeppSyncError,
] as const;

const migrationFailureMessages: Partial<Record<DatabaseMigrationErrorCode, string>> = {
  migration_history_mismatch:
    "The local archive's migration history does not match this version of ZeppLens",
  newer_schema:
    "The local archive was created by a newer version of ZeppLens; upgrade ZeppLens to open it",
};

/** Returns a user-safe one-line message for a known failure, or undefined for unexpected ones. */
export function describeCommandFailure(error: unknown): string | undefined {
  if (error instanceof ZeppSyncError && (error.status === 401 || error.status === 403)) {
    return sessionRejectedMessage;
  }
  if (userFacingErrors.some((type) => error instanceof type)) return (error as Error).message;
  if (error instanceof DatabaseSnapshotError) {
    const rollbackPath = (error as { rollbackPath?: unknown }).rollbackPath;
    return typeof rollbackPath === "string"
      ? `${error.message}; the previous archive was saved to ${rollbackPath}`
      : error.message;
  }
  if (error instanceof AuthMetadataInvalidError) {
    return `Authentication metadata is invalid (${error.path}); remove it and run zepplens login again`;
  }
  for (const cause of causeChain(error)) {
    if (cause instanceof DatabaseMigrationError) return migrationFailureMessages[cause.code];
    if (cause instanceof DatabaseNotInitializedError) {
      return "The local archive is empty or is not a ZeppLens archive";
    }
    if (cause instanceof DatabaseIntegrityError)
      return "The local archive is unreadable or corrupt";
    if (cause instanceof SQLiteError && isCorruptDatabaseCode(cause.code)) {
      return "The local archive is unreadable or corrupt";
    }
    if (cause instanceof SQLiteError && /^SQLITE_(BUSY|LOCKED)/.test(cause.code ?? "")) {
      return "The local archive is locked by another process; try again shortly";
    }
    if (
      cause instanceof SQLiteError &&
      /^SQLITE_(CANTOPEN|READONLY|PERM|AUTH)/.test(cause.code ?? "")
    ) {
      return "The local archive cannot be opened; check its file permissions";
    }
  }
  return undefined;
}

export function isCorruptDatabaseCode(code: string | undefined): boolean {
  return code === "SQLITE_NOTADB" || !!code?.startsWith("SQLITE_CORRUPT");
}

export function* causeChain(error: unknown): Generator<unknown> {
  let current = error;
  for (let depth = 0; depth < 8 && current !== undefined; depth += 1) {
    yield current;
    current = current instanceof Error ? current.cause : undefined;
  }
}

export function parseLoginArguments(args: readonly string[], command: LoginCommand): void {
  if (args.length === 0) return;
  if (command === "setup" && args.length === 1 && args[0] === "--open") return;
  if (
    command === "setup" &&
    args.length === 2 &&
    args.includes("--open") &&
    args.includes("--credential-stdin")
  )
    return;
  if (args.length === 1 && args[0] === "--credential-stdin") return;
  if (args.length === 1 && args[0] === "--check") return;
  if (args.length === 2 && args[0] === "--har" && args[1] && !args[1].startsWith("--")) return;
  throw new CliError(
    `Usage: zepplens ${command} [${command === "setup" ? "--open | --credential-stdin [--open]" : "--credential-stdin"} | --har <path> | --check]`,
  );
}

/** Writes an export without ever replacing an existing file. */
export async function exportToNewFile(
  query: SqliteHealthQuery,
  options: {
    endAt: string;
    format: HealthExportFormat;
    includeWorkouts?: boolean;
    outputPath: string;
    startAt: string;
  },
): Promise<HealthExportResult> {
  if (options.includeWorkouts && options.format === "csv") {
    throw new CliError("Workouts export requires --format json");
  }
  try {
    return await exportHealthMetrics(
      query,
      options.outputPath,
      options.format,
      {
        endAt: options.endAt,
        startAt: options.startAt,
      },
      options.includeWorkouts ? { includeWorkouts: true } : undefined,
    );
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === "EEXIST" && (await pathExists(options.outputPath))) {
      throw new CliError(`Export file already exists: ${options.outputPath}`);
    }
    throw error;
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

function isDataCommand(command: string): command is DataCommand {
  return dataCommands.has(command as DataCommand);
}

export function parseExportOptions(
  args: readonly string[],
  exportDirectory: string,
): {
  endAt: string;
  format: "json" | "csv";
  includeWorkouts?: true;
  outputPath: string;
  startAt: string;
} {
  const values = new Map<string, string>();
  let includeWorkouts = false;
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (flag === "--include-workouts") {
      if (includeWorkouts) throw exportUsage();
      includeWorkouts = true;
      continue;
    }
    const value = args[index + 1];
    if (
      !flag ||
      !value ||
      !["--from", "--to", "--format", "--output"].includes(flag) ||
      values.has(flag)
    ) {
      throw exportUsage();
    }
    values.set(flag, value);
    index += 1;
  }
  const from = values.get("--from");
  const to = values.get("--to");
  const format = values.get("--format");
  if (!from || !to || (format !== "json" && format !== "csv")) throw exportUsage();
  if (includeWorkouts && format === "csv") {
    throw new CliError("Workouts export requires --format json");
  }
  const start = parseCalendarDate(from);
  const inclusiveEnd = parseCalendarDate(to);
  if (start > inclusiveEnd) throw new CliError("Export date range is invalid");
  const endAt = new Date(inclusiveEnd + 24 * 60 * 60 * 1_000).toISOString();
  return {
    endAt,
    format,
    ...(includeWorkouts ? { includeWorkouts: true } : {}),
    outputPath:
      values.get("--output") ?? join(exportDirectory, `zepplens-export-${from}-to-${to}.${format}`),
    startAt: new Date(start).toISOString(),
  };
}

export function parseServeOptions(args: readonly string[]): {
  apiTokenStdin?: true;
  encryptedStore?: true;
  hostname: "0.0.0.0" | "127.0.0.1";
  open: boolean;
  port: number;
} {
  let apiTokenStdin = false;
  let encryptedStore = false;
  let hostname: "0.0.0.0" | "127.0.0.1" = "127.0.0.1";
  let hostSeen = false;
  let open = false;
  let port = 43_921;
  let portSeen = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--open" && !open) {
      open = true;
      continue;
    }
    if (argument === "--encrypted-store" && !encryptedStore) {
      encryptedStore = true;
      continue;
    }
    if (argument === "--api-token-stdin" && !apiTokenStdin) {
      apiTokenStdin = true;
      continue;
    }
    const portValue = args[index + 1];
    if (argument === "--port" && portValue && !portSeen) {
      port = /^\d{1,5}$/.test(portValue) ? Number(portValue) : Number.NaN;
      portSeen = true;
      index += 1;
      continue;
    }
    if (argument === "--host" && args[index + 1] && !hostSeen) {
      const value = args[index + 1];
      if (value !== "127.0.0.1" && value !== "0.0.0.0") {
        throw new CliError("Dashboard host must be 127.0.0.1 or 0.0.0.0");
      }
      hostname = value;
      hostSeen = true;
      index += 1;
      continue;
    }
    throw serveUsage();
  }
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new CliError("Dashboard port must be between 1 and 65535");
  }
  if (encryptedStore && (apiTokenStdin || hostname !== "127.0.0.1"))
    throw new CliError(
      "Dashboard --encrypted-store requires loopback and exclusive use of piped input",
    );
  return {
    ...(encryptedStore ? { encryptedStore: true } : {}),
    ...(apiTokenStdin ? { apiTokenStdin: true } : {}),
    hostname,
    open,
    port,
  };
}

function serveUsage(): CliError {
  return new CliError(
    "Usage: zepplens serve [--open] [--port <port>] [--host <127.0.0.1|0.0.0.0>] [--api-token-stdin | --encrypted-store]",
  );
}

export type SyncStreamSelection = "all" | "daily" | "extended" | "workouts";

export function parseSyncOptions(args: readonly string[]): {
  backfillFrom?: string;
  encryptedStore: boolean;
  json: boolean;
  streams?: SyncStreamSelection;
} {
  let backfillFrom: string | undefined;
  let encryptedStore = false;
  let json = false;
  let streams: SyncStreamSelection | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--encrypted-store" && !encryptedStore) {
      encryptedStore = true;
      continue;
    }
    if (argument === "--json" && !json) {
      json = true;
      continue;
    }
    if (argument === "--backfill-from" && args[index + 1] && backfillFrom === undefined) {
      const value = args[index + 1] ?? "";
      parseCalendarDate(value, "Backfill date is invalid");
      backfillFrom = value;
      index += 1;
      continue;
    }
    if (argument === "--streams" && args[index + 1] && streams === undefined) {
      const value = args[index + 1];
      if (value !== "all" && value !== "daily" && value !== "extended" && value !== "workouts") {
        throw new CliError("Sync streams must be all, daily, extended, or workouts");
      }
      streams = value;
      index += 1;
      continue;
    }
    throw syncUsage();
  }
  return {
    ...(backfillFrom !== undefined ? { backfillFrom } : {}),
    encryptedStore,
    json,
    ...(streams !== undefined ? { streams } : {}),
  };
}

function syncUsage(): CliError {
  return new CliError(
    "Usage: zepplens sync [--json] [--encrypted-store] [--backfill-from <YYYY-MM-DD>] [--streams <all|daily|extended|workouts>]",
  );
}

function parseCalendarDate(value: string, message = "Export date is invalid"): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new CliError(message);
  const parsed = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== value) {
    throw new CliError(message);
  }
  return parsed;
}

function exportUsage(): CliError {
  return new CliError(
    "Usage: zepplens export --from <YYYY-MM-DD> --to <YYYY-MM-DD> --format <json|csv> [--output <path>] [--include-workouts]",
  );
}
