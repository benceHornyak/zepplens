import { Buffer } from "node:buffer";
import { networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import {
  AuthenticationError,
  CompleteAuthentication,
  type CredentialSecretStore,
  LoginAttemptError,
  SyncCancelledError,
  SyncHealthData,
  VerifyStoredAuthentication,
} from "@zepplens/application";
import { zepplensVersion } from "@zepplens/contracts";
import {
  DashboardServerError,
  GuidedSyncError,
  startDashboardServer,
  startLoginHandoffServer,
} from "@zepplens/http";
import {
  ArchiveAccountMismatchError,
  ArchiveRestoreLock,
  AuthenticationLockError,
  assertArchiveAccountCompatible,
  combineSyncSources,
  createDatabaseSnapshot,
  createNativeSecretStore,
  currentApplicationDataPaths,
  DatabaseLockError,
  DatabaseNotInitializedError,
  EncryptedFileSecretStore,
  EncryptedSecretStoreError,
  extractZeppCredentialFromHar,
  FileAuthenticationWriteLock,
  FileDatabaseWriteLock,
  HarCredentialError,
  JsonAuthMetadataStore,
  openQueryDatabase,
  openWritableDatabase,
  registerArchiveReader,
  restoreDatabaseSnapshot,
  SqliteHealthQuery,
  SqliteSyncRepository,
  ZeppAuthProbe,
  ZeppBandDataSource,
  ZeppExtendedSource,
  ZeppSyncError,
} from "@zepplens/infrastructure";
import { startZeppLensMcpStdio } from "@zepplens/mcp";
import {
  CliError,
  causeChain,
  type DataCommand,
  describeCommandFailure,
  exportToNewFile,
  type LoginCommand,
  noArchiveMessage,
  notConnectedMessage,
  parseExportOptions,
  parseServeOptions,
  parseSyncOptions,
  runCli,
} from "./cli";
import { collectDiagnostics } from "./diagnostics";
import { parseEncryptedStoreOption, readPipedPassphrase } from "./encrypted-store-options";
import { readHarFile } from "./har-file";
import { readPipedCredential, runLoginCommand } from "./login-command";
import { openMcpArchive } from "./mcp-archive";
import { serveArchive } from "./serve-command";
import { readPipedApiToken } from "./serve-token-options";
import { openStandardInput, waitForAbortOrInputEnd } from "./standard-input";
import { createSyncProgressReporter } from "./sync-progress";
import { createSyncSecretStore } from "./sync-secret-store";
import { openSystemBrowser } from "./system-browser";

declare const DASHBOARD_HTML_BASE64: string;
const dashboardHtml =
  typeof DASHBOARD_HTML_BASE64 === "string"
    ? Buffer.from(DASHBOARD_HTML_BASE64, "base64").toString("utf8")
    : "<!doctype html><main>Run bun run build to embed the ZeppLens dashboard.</main>";

async function login(
  args: readonly string[],
  command: LoginCommand,
  signal: AbortSignal,
): Promise<void> {
  const storageOption = parseEncryptedStoreOption(args);
  const paths = currentApplicationDataPaths();
  const metadataPath = paths.authMetadata;
  const metadata = new JsonAuthMetadataStore(metadataPath);
  const probe = new ZeppAuthProbe({
    now: () => new Date(),
    userAgent: `zepplens/${zepplensVersion}`,
  });
  const secrets = storageOption.encrypted
    ? new EncryptedFileSecretStore(
        join(dirname(metadataPath), "credential.enc.json"),
        await readPipedPassphrase(Bun.stdin.stream(), !!process.stdin.isTTY),
      )
    : createNativeSecretStore();
  const complete = new CompleteAuthentication({
    lock: new FileAuthenticationWriteLock(`${metadataPath}.lock`),
    metadata,
    now: () => new Date(),
    probe,
    secrets,
  });
  const verifyStored = new VerifyStoredAuthentication({ metadata, probe, secrets });

  let openDashboard = false;
  let connectedAccount: string | undefined;
  try {
    await runLoginCommand(
      storageOption.loginArgs,
      {
        complete: (candidate, handoffSignal) =>
          new FileDatabaseWriteLock(paths.databaseLock).runExclusive(async () => {
            if (await Bun.file(paths.database).exists()) {
              try {
                using database = openQueryDatabase(paths.database);
                assertArchiveAccountCompatible(database, candidate.accountId);
              } catch (error) {
                // An empty, never-initialized archive file claims no account.
                if (
                  ![...causeChain(error)].some(
                    (cause) => cause instanceof DatabaseNotInitializedError,
                  )
                ) {
                  throw error;
                }
              }
            }
            const verified = await complete.execute(candidate, handoffSignal);
            connectedAccount = verified.accountId;
            return verified;
          }),
        extractCredential: extractZeppCredentialFromHar,
        openBrowser: openSystemBrowser,
        readCredential: () => readPipedCredential(Bun.stdin.stream(), !!process.stdin.isTTY),
        readHar: readHarFile,
        startHandoff: (onHar, verified, checkStored) =>
          startLoginHandoffServer({
            onHar,
            async onCheck(checkSignal) {
              const stored = await checkStored(checkSignal);
              connectedAccount = stored.accountId;
            },
            resume: !!verified,
            describeFailure(error) {
              if (error instanceof ArchiveAccountMismatchError) return "account";
              if (error instanceof HarCredentialError) return error.code;
              if (error instanceof AuthenticationError) {
                if (error.code === "not_authenticated") return "missing";
                if (error.code === "credentials_rejected") return "rejected";
                if (error.code === "service_unavailable" || error.code === "network_unavailable")
                  return "offline";
              }
              return "unknown";
            },
            ...(command === "setup"
              ? {
                  sync: (syncSignal, progress, from) =>
                    guidedSync(
                      secrets,
                      syncSignal,
                      progress,
                      verified?.accountId ?? connectedAccount,
                      from,
                    ),
                  onFinish: (open) => {
                    openDashboard = open;
                  },
                }
              : {}),
          }),
        verifyStored: (checkSignal) => verifyStored.execute(checkSignal),
        write: console.log,
      },
      signal,
      command,
    );
    if (openDashboard) await executeDataCommand("serve", ["--open"], signal);
  } catch (error) {
    if (
      error instanceof CliError ||
      error instanceof ArchiveAccountMismatchError ||
      error instanceof AuthenticationError ||
      error instanceof AuthenticationLockError ||
      error instanceof DatabaseLockError ||
      error instanceof EncryptedSecretStoreError ||
      error instanceof HarCredentialError ||
      error instanceof LoginAttemptError
    ) {
      throw new CliError(error.message);
    }
    throw error;
  }
}

class MissingConnection extends CliError {}

function syncFailureReason(error: unknown): import("@zepplens/contracts").SyncFailure {
  for (const cause of causeChain(error)) {
    if (cause instanceof MissingConnection || cause instanceof AuthenticationError) return "auth";
    if (cause instanceof EncryptedSecretStoreError) return "encrypted";
    if (cause instanceof DatabaseLockError) return "locked";
    if (cause instanceof ArchiveAccountMismatchError) return "account";
    if (cause instanceof ZeppSyncError) {
      if (cause.status === 401 || cause.status === 403) return "auth";
      if (cause.status === 429) return "rate_limit";
      return "zepp";
    }
    if (
      cause instanceof Error &&
      (cause.name === "TimeoutError" ||
        ("code" in cause &&
          ["ENOTFOUND", "ECONNREFUSED", "ETIMEDOUT", "ECONNRESET"].includes(String(cause.code))))
    )
      return "network";
  }
  return "unknown";
}

async function guidedSync(
  store: CredentialSecretStore | undefined,
  signal: AbortSignal,
  progress: (count: number) => void,
  account?: string,
  from?: string,
) {
  try {
    await syncArchive([], signal, progress, account, from, store);
  } catch (error) {
    if (signal.aborted) throw error;
    const reason = syncFailureReason(error);
    console.error(`ZeppLens sync failed (${reason})`);
    throw new GuidedSyncError(reason);
  }
}

async function syncArchive(
  args: readonly string[],
  signal: AbortSignal,
  progress?: (count: number) => void,
  expectedAccount?: string,
  guidedHistoryFrom?: string,
  store?: CredentialSecretStore,
) {
  const paths = currentApplicationDataPaths();
  const syncOptions = parseSyncOptions(args);
  const secrets =
    store ??
    (await createSyncSecretStore({
      encrypted: syncOptions.encryptedStore,
      encryptedStorePath: join(dirname(paths.authMetadata), "credential.enc.json"),
      interactive: !!process.stdin.isTTY,
      passphraseStream: Bun.stdin.stream(),
    }));
  await new FileDatabaseWriteLock(paths.databaseLock).runExclusive(async () => {
    const metadata = await new JsonAuthMetadataStore(paths.authMetadata).load();
    if (!metadata) throw new MissingConnection(notConnectedMessage);
    const token = await secrets.load();
    if (!token) throw new MissingConnection(notConnectedMessage);
    if (expectedAccount && metadata.accountId !== expectedAccount)
      throw new ArchiveAccountMismatchError();
    const opened = await openWritableDatabase(paths.database, paths.backupDirectory, {
      archiveAccountId: metadata.accountId,
    });
    using database = opened.database;
    const credentials = {
      accountId: metadata.accountId,
      regionOrigin: metadata.regionOrigin,
      token,
    };
    const streamSelection = syncOptions.streams ?? "all";
    const backfillOption = syncOptions.backfillFrom
      ? { backfillFrom: syncOptions.backfillFrom }
      : {};
    // Guided history always refreshes forward cursors first. CLI backfill remains historical only.
    const sources = [
      ...(streamSelection === "all" || streamSelection === "extended"
        ? [new ZeppExtendedSource(credentials, backfillOption)]
        : streamSelection === "workouts"
          ? [
              new ZeppExtendedSource(credentials, {
                ...backfillOption,
                includeMetrics: false,
                includeWorkouts: true,
              }),
            ]
          : []),
      ...(streamSelection === "all" || streamSelection === "daily"
        ? [new ZeppBandDataSource(credentials, backfillOption)]
        : []),
      ...(guidedHistoryFrom
        ? [
            new ZeppExtendedSource(credentials, { backfillFrom: guidedHistoryFrom }),
            new ZeppBandDataSource(credentials, { backfillFrom: guidedHistoryFrom }),
          ]
        : []),
    ];
    // Guided sync reports to the browser. A terminal sync gets its own progress line.
    const terminal = progress
      ? undefined
      : createSyncProgressReporter(process.stderr, { json: syncOptions.json });
    try {
      const result = await new SyncHealthData(
        combineSyncSources(...sources),
        new SqliteSyncRepository(database),
      ).execute(signal, progress ?? terminal?.update);
      terminal?.done();
      if (!progress) writeResult(result, syncOptions.json);
    } catch (error) {
      terminal?.done();
      throw error;
    }
  });
}

async function executeDataCommand(
  command: DataCommand,
  args: readonly string[],
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) throw new CliError("Command was cancelled");
  const paths = currentApplicationDataPaths();
  try {
    if (command === "status") {
      requireOptionalJson(args, "status");
      using reader = await registerArchiveReader(paths);
      if (!reader || !(await Bun.file(paths.database).exists()))
        throw new CliError(noArchiveMessage);
      using database = openQueryDatabase(paths.database);
      writeResult(new SqliteHealthQuery(database).status(), args.includes("--json"));
      return;
    }
    if (command === "sync") {
      await syncArchive(args, signal);
      return;
    }
    if (command === "backup") {
      requireOptionalJson(args, "backup");
      const archiveAccountId = (await new JsonAuthMetadataStore(paths.authMetadata).load())
        ?.accountId;
      await new FileDatabaseWriteLock(paths.databaseLock).runExclusive(async () => {
        const opened = await openWritableDatabase(paths.database, paths.backupDirectory, {
          ...(archiveAccountId ? { archiveAccountId } : {}),
        });
        using database = opened.database;
        const snapshot = await createDatabaseSnapshot(database, paths.backupDirectory);
        writeResult(
          { path: snapshot.databasePath, recordCounts: snapshot.manifest.recordCounts },
          args.includes("--json"),
        );
      });
      return;
    }
    if (command === "restore") {
      const { json, value } = requirePathAndOptionalJson(args, "restore");
      await new ArchiveRestoreLock(paths).runExclusive(async () => {
        const archiveAccountId = (await new JsonAuthMetadataStore(paths.authMetadata).load())
          ?.accountId;
        const restored = await restoreDatabaseSnapshot(
          value,
          paths.database,
          paths.backupDirectory,
          archiveAccountId ? { archiveAccountId } : {},
        );
        writeResult({ restoredFrom: value, rollbackPath: restored.rollbackPath }, json);
      });
      return;
    }
    if (command === "diagnostics") {
      requireOptionalJson(args, "diagnostics");
      using _reader = await registerArchiveReader(paths);
      writeResult(await collectDiagnostics(paths), args.includes("--json"));
      return;
    }
    if (command === "serve") {
      const serveOptions = parseServeOptions(args);
      const store = serveOptions.encryptedStore
        ? await createSyncSecretStore({
            encrypted: true,
            encryptedStorePath: join(dirname(paths.authMetadata), "credential.enc.json"),
            interactive: !!process.stdin.isTTY,
            passphraseStream: Bun.stdin.stream(),
          })
        : undefined;
      const apiToken = serveOptions.apiTokenStdin
        ? await readPipedApiToken(Bun.stdin.stream(), !!process.stdin.isTTY)
        : undefined;
      const archiveAccountId = (await new JsonAuthMetadataStore(paths.authMetadata).load())
        ?.accountId;
      const allowedHosts =
        serveOptions.hostname === "0.0.0.0" ? localIpv4Addresses() : ["127.0.0.1"];
      await serveArchive({
        archiveAccountId,
        async onReady(server) {
          if (serveOptions.hostname === "0.0.0.0") {
            console.error(
              apiToken
                ? "NOTE: ZeppLens is exposed to devices on your local network with bearer-token authentication over unencrypted HTTP."
                : "WARNING: ZeppLens is exposed without authentication to devices on your local network.",
            );
          }
          for (const url of server.urls) console.log(`ZeppLens dashboard: ${url}`);
          if (serveOptions.open) await openSystemBrowser(server.url.toString());
        },
        paths,
        signal,
        startServer: (query) =>
          startDashboardServer({
            allowedHosts,
            sync: (syncSignal, progress, from) =>
              guidedSync(store, syncSignal, progress, archiveAccountId, from),
            fallbackToFreePort: serveOptions.open && !args.includes("--port"),
            ...(apiToken ? { apiToken } : {}),
            html: dashboardHtml,
            hostname: serveOptions.hostname,
            port: serveOptions.port,
            query,
          }),
      });
      return;
    }
    if (command === "mcp") {
      requireNoArguments(args, "mcp");
      // Starts before the first sync too: tools answer with a setup hint until the archive exists.
      using archive = await openMcpArchive(paths);
      using input = openStandardInput();
      const handle = startZeppLensMcpStdio(
        () => archive.query(),
        () => {
          console.error("MCP transport failed");
        },
        input.stream,
      );
      try {
        await waitForAbortOrInputEnd(signal, input.ended);
      } finally {
        await handle.close();
      }
      return;
    }
    if (command === "export") {
      const options = parseExportOptions(args, paths.exportDirectory);
      using reader = await registerArchiveReader(paths);
      if (!reader || !(await Bun.file(paths.database).exists()))
        throw new CliError(noArchiveMessage);
      using database = openQueryDatabase(paths.database);
      const result = await exportToNewFile(new SqliteHealthQuery(database), options);
      writeResult(
        {
          format: options.format,
          path: options.outputPath,
          records: result.records,
          ...(result.workouts !== undefined ? { workouts: result.workouts } : {}),
        },
        true,
      );
      return;
    }
    throw new CliError(`Unsupported command: ${command}`);
  } catch (error) {
    if (
      error instanceof CliError ||
      error instanceof ArchiveAccountMismatchError ||
      error instanceof DatabaseLockError ||
      error instanceof DashboardServerError ||
      error instanceof EncryptedSecretStoreError ||
      error instanceof SyncCancelledError ||
      error instanceof ZeppSyncError
    ) {
      throw new CliError(describeCommandFailure(error) ?? error.message);
    }
    throw error;
  }
}

function localIpv4Addresses(): string[] {
  const addresses = new Set(["127.0.0.1"]);
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) {
        addresses.add(entry.address);
      }
    }
  }
  return [...addresses];
}

function requireOptionalJson(args: readonly string[], command: string): void {
  if (args.length === 0 || (args.length === 1 && args[0] === "--json")) return;
  throw new CliError(`Usage: zepplens ${command} [--json]`);
}

function requireNoArguments(args: readonly string[], command: string): void {
  if (args.length === 0) return;
  throw new CliError(`Usage: zepplens ${command}`);
}

function requirePathAndOptionalJson(
  args: readonly string[],
  command: string,
): { json: boolean; value: string } {
  const json = args.includes("--json");
  const values = args.filter((argument) => argument !== "--json");
  if (values.length !== 1 || !values[0] || args.length !== values.length + Number(json)) {
    throw new CliError(`Usage: zepplens ${command} <snapshot> [--json]`);
  }
  return { json, value: values[0] };
}

function writeResult(value: unknown, json: boolean): void {
  console.log(json ? JSON.stringify(value) : JSON.stringify(value, null, 2));
}

async function main() {
  const cancellation = new AbortController();
  const cancel = () => cancellation.abort();
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  const exitCode = await runCli(Bun.argv.slice(2), {
    execute: (command, args) => executeDataCommand(command, args, cancellation.signal),
    login: (args, command) => login(args, command, cancellation.signal),
    stderr: console.error,
    stdout: console.log,
  });
  process.off("SIGINT", cancel);
  process.off("SIGTERM", cancel);
  process.exitCode = exitCode;
  if (Bun.argv[2] === "mcp") {
    // The stdin reader thread may still be parked in a read nothing can interrupt. It is unref'd,
    // so the process exits as soon as stdout drains; should anything still hold it, this ends it.
    setTimeout(() => process.exit(), 2_000).unref();
  }
}

await main();
