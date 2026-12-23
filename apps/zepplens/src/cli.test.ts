import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AuthMetadataInvalidError,
  applicationDataPaths,
  DatabaseIntegrityError,
  DatabaseMigrationError,
  DatabaseNotInitializedError,
  DatabaseSnapshotError,
  EncryptedFileSecretStore,
  openQueryDatabase,
  openWritableDatabase,
  SqliteHealthQuery,
  ZeppSyncError,
} from "@zepplens/infrastructure";
import {
  CliError,
  describeCommandFailure,
  exportToNewFile,
  noArchiveMessage,
  notConnectedMessage,
  parseExportOptions,
  parseLoginArguments,
  parseServeOptions,
  parseSyncOptions,
  runCli,
  sessionRejectedMessage,
} from "./cli";

const genericFailure = "Command failed. Run zepplens diagnostics for more information.";

function captureFailure(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("Expected the operation to fail");
}

describe("runCli", () => {
  test("routes login and setup through the same authentication command", async () => {
    const calls: string[][] = [];
    const output: string[] = [];
    const dependencies = {
      execute: async () => undefined,
      login: async (args: readonly string[]) => {
        calls.push([...args]);
      },
      stderr: (message: string) => output.push(`err:${message}`),
      stdout: (message: string) => output.push(message),
    };

    expect(await runCli(["login", "--har", "export.har"], dependencies)).toBe(0);
    expect(await runCli(["setup"], dependencies)).toBe(0);
    expect(calls).toEqual([["--har", "export.har"], []]);
    expect(output).toEqual([]);
  });

  test("tells login which command name the user typed", async () => {
    const commands: string[] = [];
    const dependencies = {
      execute: async () => undefined,
      login: async (_args: readonly string[], command: "login" | "setup") => {
        commands.push(command);
      },
      stderr: () => undefined,
      stdout: () => undefined,
    };

    await runCli(["setup", "--check"], dependencies);
    await runCli(["login", "--check"], dependencies);
    expect(commands).toEqual(["setup", "login"]);
  });

  test("documents --encrypted-store for both setup and login", async () => {
    const output: string[] = [];
    await runCli(["help"], {
      execute: async () => undefined,
      login: async () => undefined,
      stderr: () => undefined,
      stdout: (message) => output.push(message),
    });
    const help = output.join("\n");
    expect(help).toContain("zepplens setup (--har <path> | --check) --encrypted-store");
    expect(help).toContain("zepplens login (--har <path> | --check) --encrypted-store");
    expect(help).toContain(
      "zepplens export --from <YYYY-MM-DD> --to <YYYY-MM-DD> --format <json|csv> [--output <path>] [--include-workouts]",
    );
    expect(help).toContain(
      "zepplens serve [--open] [--port <port>] [--host <127.0.0.1|0.0.0.0>] [--api-token-stdin | --encrypted-store]",
    );
    expect(help).toContain("--api-token-stdin");
  });

  test("prints the real encrypted-store passphrase error from login", async () => {
    const errors: string[] = [];
    const exitCode = await runCli(["login", "--har", "x.har", "--encrypted-store"], {
      execute: async () => undefined,
      login: async () => {
        new EncryptedFileSecretStore("/unused/credential.enc.json", "short");
      },
      stderr: (message) => errors.push(message),
      stdout: () => undefined,
    });
    expect(exitCode).toBe(1);
    expect(errors).toEqual(["Passphrase must be at least 16 UTF-8 bytes"]);
  });

  test("has stable help and usage exit codes", async () => {
    const output: string[] = [];
    const dependencies = {
      execute: async () => undefined,
      login: async () => undefined,
      stderr: (message: string) => output.push(`err:${message}`),
      stdout: (message: string) => output.push(message),
    };

    expect(await runCli([], dependencies)).toBe(0);
    expect(output.join("\n")).toContain(
      "zepplens login [--credential-stdin | --har <path> | --check]",
    );
    expect(output.join("\n")).not.toMatch(/email|password/i);

    output.length = 0;
    expect(await runCli(["--version"], dependencies)).toBe(0);
    expect(output).toEqual(["zepplens 0.1.1"]);

    output.length = 0;
    expect(await runCli(["unknown"], dependencies)).toBe(2);
    expect(output.join("\n")).toContain("Unknown command");
  });

  test("routes the documented data, server, and MCP commands through one command tree", async () => {
    const calls: Array<{ args: readonly string[]; command: string }> = [];
    const dependencies = {
      execute: async (command: string, args: readonly string[]) => {
        calls.push({ args, command });
      },
      login: async () => undefined,
      stderr: () => undefined,
      stdout: () => undefined,
    };

    for (const command of [
      "sync",
      "status",
      "export",
      "serve",
      "mcp",
      "backup",
      "restore",
      "diagnostics",
    ]) {
      expect(await runCli([command, "--json"], dependencies)).toBe(0);
    }
    expect(calls.map(({ command }) => command)).toEqual([
      "sync",
      "status",
      "export",
      "serve",
      "mcp",
      "backup",
      "restore",
      "diagnostics",
    ]);
  });

  test("prints approved operational errors but redacts unexpected failures", async () => {
    const errors: string[] = [];
    const base = {
      execute: async () => undefined,
      stderr: (message: string) => errors.push(message),
      stdout: () => undefined,
    };

    expect(
      await runCli(["login"], {
        ...base,
        login: async () => {
          throw new CliError("HAR file is not valid JSON");
        },
      }),
    ).toBe(1);
    expect(errors.at(-1)).toBe("HAR file is not valid JSON");

    expect(
      await runCli(["login"], {
        ...base,
        login: async () => {
          throw new Error("request failed with token secret-value");
        },
      }),
    ).toBe(1);
    expect(errors.at(-1)).toBe("Command failed. Run zepplens diagnostics for more information.");
    expect(errors.join("\n")).not.toContain("secret-value");
  });

  test("parses the documented bounded export contract with inclusive UTC dates", () => {
    expect(
      parseExportOptions(
        ["--from", "2026-01-01", "--to", "2026-09-01", "--format", "json"],
        "/exports",
      ),
    ).toEqual({
      endAt: "2026-09-02T00:00:00.000Z",
      format: "json",
      outputPath: join("/exports", "zepplens-export-2026-01-01-to-2026-09-01.json"),
      startAt: "2026-01-01T00:00:00.000Z",
    });
    expect(() =>
      parseExportOptions(["json", "--from", "2026-01-01", "--to", "2026-09-01"], "/exports"),
    ).toThrow("Usage: zepplens export --from");
    expect(() =>
      parseExportOptions(
        ["--from", "2026-09-02", "--to", "2026-09-01", "--format", "csv"],
        "/exports",
      ),
    ).toThrow("Export date range is invalid");
  });

  test("parses optional --include-workouts for JSON export and rejects invalid combinations", () => {
    expect(
      parseExportOptions(
        ["--from", "2026-01-01", "--to", "2026-09-01", "--format", "json", "--include-workouts"],
        "/exports",
      ),
    ).toEqual({
      endAt: "2026-09-02T00:00:00.000Z",
      format: "json",
      includeWorkouts: true,
      outputPath: join("/exports", "zepplens-export-2026-01-01-to-2026-09-01.json"),
      startAt: "2026-01-01T00:00:00.000Z",
    });
    expect(
      parseExportOptions(
        ["--include-workouts", "--from", "2026-01-01", "--to", "2026-09-01", "--format", "json"],
        "/exports",
      ),
    ).toEqual({
      endAt: "2026-09-02T00:00:00.000Z",
      format: "json",
      includeWorkouts: true,
      outputPath: join("/exports", "zepplens-export-2026-01-01-to-2026-09-01.json"),
      startAt: "2026-01-01T00:00:00.000Z",
    });
    expect(() =>
      parseExportOptions(
        ["--from", "2026-01-01", "--to", "2026-09-01", "--format", "csv", "--include-workouts"],
        "/exports",
      ),
    ).toThrow(new CliError("Workouts export requires --format json"));
    expect(() =>
      parseExportOptions(
        [
          "--from",
          "2026-01-01",
          "--to",
          "2026-09-01",
          "--format",
          "json",
          "--include-workouts",
          "--include-workouts",
        ],
        "/exports",
      ),
    ).toThrow("Usage: zepplens export --from");
    expect(() =>
      parseExportOptions(
        [
          "--from",
          "2026-01-01",
          "--to",
          "2026-09-01",
          "--format",
          "json",
          "--include-workouts",
          "true",
        ],
        "/exports",
      ),
    ).toThrow("Usage: zepplens export --from");
  });

  test("rejects duplicate or invalid dashboard options", () => {
    expect(parseServeOptions(["--open", "--port", "43921", "--host", "0.0.0.0"])).toEqual({
      hostname: "0.0.0.0",
      open: true,
      port: 43_921,
    });
    expect(parseServeOptions(["--encrypted-store", "--open"]).encryptedStore).toBe(true);
    for (const flags of [["--api-token-stdin"], ["--host", "0.0.0.0"], ["--encrypted-store"]])
      expect(() => parseServeOptions(["--encrypted-store", ...flags])).toThrow();
    expect(parseServeOptions([])).toEqual({
      hostname: "127.0.0.1",
      open: false,
      port: 43_921,
    });
    expect(parseServeOptions(["--api-token-stdin", "--host", "0.0.0.0", "--port", "8080"])).toEqual(
      {
        apiTokenStdin: true,
        hostname: "0.0.0.0",
        open: false,
        port: 8_080,
      },
    );
    expect(() => parseServeOptions(["--api-token-stdin", "--api-token-stdin"])).toThrow(
      "Usage: zepplens serve",
    );
    expect(() => parseServeOptions(["--api-token-stdin", "inline-value"])).toThrow(
      "Usage: zepplens serve",
    );
    expect(() => parseServeOptions(["--api-token", "inline-value"])).toThrow(
      "Usage: zepplens serve",
    );
    expect(() => parseServeOptions(["--port", "43921", "--port", "5000"])).toThrow(
      "Usage: zepplens serve",
    );
    expect(() => parseServeOptions(["--open", "--open"])).toThrow("Usage: zepplens serve");
    expect(() => parseServeOptions(["--host", "192.168.1.10"])).toThrow(
      "Dashboard host must be 127.0.0.1 or 0.0.0.0",
    );
  });

  test("accepts only decimal integer dashboard ports", () => {
    expect(parseServeOptions(["--port", "8080"]).port).toBe(8_080);
    expect(parseServeOptions(["--port", "65535"]).port).toBe(65_535);
    for (const port of ["0xddae", "1e3", "+80", "-1", " 80", "80 ", "80.0", "1.5", "0", "65536"]) {
      expect(() => parseServeOptions(["--port", port])).toThrow(
        "Dashboard port must be between 1 and 65535",
      );
    }
  });

  test("parses explicit encrypted sync storage and backfill options without allowing ambiguous flags", () => {
    expect(parseSyncOptions(["--encrypted-store", "--json"])).toEqual({
      encryptedStore: true,
      json: true,
    });
    expect(parseSyncOptions([])).toEqual({ encryptedStore: false, json: false });
    expect(
      parseSyncOptions(["--json", "--backfill-from", "2024-01-01", "--streams", "workouts"]),
    ).toEqual({
      backfillFrom: "2024-01-01",
      encryptedStore: false,
      json: true,
      streams: "workouts",
    });
    expect(() => parseSyncOptions(["--encrypted-store", "--encrypted-store"])).toThrow(
      "Usage: zepplens sync",
    );
    expect(() => parseSyncOptions(["--backfill-from", "2024-02-30"])).toThrow(
      "Backfill date is invalid",
    );
    expect(() => parseSyncOptions(["--backfill-from"])).toThrow("Usage: zepplens sync");
    expect(() => parseSyncOptions(["--streams", "invalid"])).toThrow(
      "Sync streams must be all, daily, extended, or workouts",
    );
    expect(() =>
      parseSyncOptions(["--backfill-from", "2024-01-01", "--backfill-from", "2023-01-01"]),
    ).toThrow("Usage: zepplens sync");
  });
});

describe("parseLoginArguments", () => {
  test("accepts the documented login shapes", () => {
    expect(() => parseLoginArguments([], "login")).not.toThrow();
    expect(() => parseLoginArguments(["--check"], "setup")).not.toThrow();
    expect(() => parseLoginArguments(["--open"], "setup")).not.toThrow();
    expect(() => parseLoginArguments(["--open"], "login")).toThrow();
    expect(() => parseLoginArguments(["--open", "--credential-stdin"], "setup")).not.toThrow();
    expect(() => parseLoginArguments(["--credential-stdin", "--open"], "login")).toThrow();
    expect(() => parseLoginArguments(["--har", "export.har"], "setup")).not.toThrow();
  });

  test("names the command the user typed in usage errors", () => {
    for (const args of [
      ["now"],
      ["--har"],
      ["--check", "--har", "x"],
      ["--check", "--json"],
      ["--email"],
      ["--email", "--open"],
      ["--har", "--credential-stdin"],
      ["--credential-stdin", "secret"],
      ["--open", "--credential-stdin", "--check"],
    ]) {
      expect(() => parseLoginArguments(args, "setup")).toThrow(
        "Usage: zepplens setup [--open | --credential-stdin [--open] | --har <path> | --check]",
      );
      expect(() => parseLoginArguments(args, "login")).toThrow(
        "Usage: zepplens login [--credential-stdin | --har <path> | --check]",
      );
    }
  });
});

describe("describeCommandFailure", () => {
  test("names schema problems instead of the generic failure, also when wrapped", () => {
    const newer = new DatabaseMigrationError(
      "newer_schema",
      "Database schema is newer than this build",
    );
    const message =
      "The local archive was created by a newer version of ZeppLens; upgrade ZeppLens to open it";
    expect(describeCommandFailure(newer)).toBe(message);
    expect(
      describeCommandFailure(
        new Error("Read-only database could not be opened safely", { cause: newer }),
      ),
    ).toBe(message);
    expect(
      describeCommandFailure(
        new DatabaseMigrationError(
          "migration_history_mismatch",
          "Migration history does not match this build",
        ),
      ),
    ).toBe("The local archive's migration history does not match this version of ZeppLens");
    expect(
      describeCommandFailure(
        new DatabaseMigrationError("invalid_migration_set", "Migrations must be append-only"),
      ),
    ).toBeUndefined();
  });

  test("names an unreadable archive without SQLite error text", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-cli-"));
    const path = join(directory, "zepplens.sqlite3");
    await Bun.write(path, "not a sqlite database\n".repeat(300));

    const error = captureFailure(() => openQueryDatabase(path));
    expect(describeCommandFailure(error)).toBe("The local archive is unreadable or corrupt");
  });

  test("names a locked or permission-blocked archive instead of failing generically", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-cli-"));
    const path = join(directory, "zepplens.sqlite3");
    {
      const opened = await openWritableDatabase(path, join(directory, "backups"));
      opened.database.close();
    }
    const holder = new Database(path);
    try {
      holder.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;");
      holder.query("SELECT count(*) FROM sqlite_master").get();
      const busy = captureFailure(() => {
        const database = new Database(path, { readwrite: true, strict: true });
        database.exec("PRAGMA busy_timeout = 0;");
        database.query("SELECT count(*) FROM sqlite_master").get();
      });
      expect(describeCommandFailure(busy)).toBe(
        "The local archive is locked by another process; try again shortly",
      );
    } finally {
      holder.close();
    }
    const cantOpen = captureFailure(
      () => new Database(join(directory, "missing", "x.sqlite3"), { readwrite: true }),
    );
    expect(describeCommandFailure(cantOpen)).toBe(
      "The local archive cannot be opened; check its file permissions",
    );
  });

  test("names an archive file that holds no ZeppLens schema", () => {
    const wrapped = new Error("Read-only database could not be opened safely", {
      cause: new DatabaseNotInitializedError(),
    });
    expect(describeCommandFailure(wrapped)).toBe(
      "The local archive is empty or is not a ZeppLens archive",
    );
  });

  test("names a failed integrity check wrapped by a database open", () => {
    const wrapped = new Error("Read-only database could not be opened safely", {
      cause: new DatabaseIntegrityError("Database integrity check failed"),
    });
    expect(describeCommandFailure(wrapped)).toBe("The local archive is unreadable or corrupt");
  });

  test("prints snapshot errors and the saved rollback path when present", () => {
    expect(
      describeCommandFailure(
        new DatabaseSnapshotError("Snapshot checksum does not match its manifest"),
      ),
    ).toBe("Snapshot checksum does not match its manifest");
    const failed = Object.assign(new DatabaseSnapshotError("Restore failed"), {
      rollbackPath: "/backups/zepplens-pre-restore.sqlite3",
    });
    expect(describeCommandFailure(failed)).toBe(
      "Restore failed; the previous archive was saved to /backups/zepplens-pre-restore.sqlite3",
    );
  });

  test("points a newcomer without an archive or connection at guided setup", () => {
    for (const message of [noArchiveMessage, notConnectedMessage, sessionRejectedMessage]) {
      expect(message).toContain("`zepplens setup --open`");
      expect(describeCommandFailure(new CliError(message))).toBe(message);
    }
    expect(noArchiveMessage).toContain("`zepplens sync`");
    expect(notConnectedMessage).toContain("`zepplens sync`");
  });

  test("turns a rejected Zepp session into a reconnect hint", () => {
    for (const status of [401, 403]) {
      expect(
        describeCommandFailure(
          new ZeppSyncError("Stored Zepp authentication was rejected", status),
        ),
      ).toBe(sessionRejectedMessage);
    }
    expect(describeCommandFailure(new ZeppSyncError("Zepp sync was rate limited", 429))).toBe(
      "Zepp sync was rate limited",
    );
  });

  test("points at invalid authentication metadata without its contents", () => {
    expect(describeCommandFailure(new AuthMetadataInvalidError("/data/auth.json"))).toBe(
      "Authentication metadata is invalid (/data/auth.json); remove it and run zepplens login again",
    );
  });

  test("keeps unexpected failures generic", async () => {
    expect(describeCommandFailure(new Error("token secret-value"))).toBeUndefined();
    expect(
      describeCommandFailure(new Error("wrapper", { cause: new Error("secret-value") })),
    ).toBeUndefined();
    expect(describeCommandFailure("secret-value")).toBeUndefined();

    const errors: string[] = [];
    await runCli(["status"], {
      execute: async () => {
        throw new Error("wrapper", { cause: new Error("secret-value") });
      },
      login: async () => undefined,
      stderr: (message) => errors.push(message),
      stdout: () => undefined,
    });
    expect(errors).toEqual([genericFailure]);
  });

  test("runCli prints mapped messages for typed errors from data commands", async () => {
    const errors: string[] = [];
    const exitCode = await runCli(["status"], {
      execute: async () => {
        throw new AuthMetadataInvalidError("/data/auth.json");
      },
      login: async () => undefined,
      stderr: (message) => errors.push(message),
      stdout: () => undefined,
    });
    expect(exitCode).toBe(1);
    expect(errors[0]).toStartWith("Authentication metadata is invalid");
  });
});

describe("exportToNewFile", () => {
  test("refuses an existing export path by name and leaves the file untouched", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-cli-"));
    const opened = await openWritableDatabase(
      join(directory, "zepplens.sqlite3"),
      join(directory, "backups"),
    );
    using database = opened.database;
    const query = new SqliteHealthQuery(database);
    const outputPath = join(directory, "exports", "zepplens-export.json");
    const options = {
      endAt: "2026-09-02T00:00:00.000Z",
      format: "json" as const,
      outputPath,
      startAt: "2026-09-01T00:00:00.000Z",
    };

    expect(await exportToNewFile(query, options)).toEqual({ records: 0 });
    const first = await readFile(outputPath, "utf8");
    await expect(exportToNewFile(query, options)).rejects.toThrow(
      new CliError(`Export file already exists: ${outputPath}`),
    );
    expect(await readFile(outputPath, "utf8")).toBe(first);
  });

  test("exports workouts when includeWorkouts is enabled and rejects CSV workout export", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-cli-"));
    const opened = await openWritableDatabase(
      join(directory, "zepplens.sqlite3"),
      join(directory, "backups"),
    );
    using database = opened.database;
    database.run(
      `INSERT INTO raw_records
        (source, endpoint, fetched_at, payload_json, payload_sha256)
       VALUES ('zepp', '/workouts', '2026-09-01T00:00:00.000Z', '{}', ?)`,
      ["0".repeat(64)],
    );
    const workout = {
      ascentMeters: null,
      averageHeartRate: 140,
      caloriesKcal: 250,
      descentMeters: null,
      detailHeartRate: null,
      detailState: "unsupported" as const,
      distanceMeters: 4_000,
      durationSeconds: 1_500,
      endedAt: "2026-09-01T06:25:00.000Z",
      id: "a".repeat(64),
      maximumHeartRate: 162,
      sport: "running",
      startedAt: "2026-09-01T06:00:00.000Z",
    };
    database.run(
      `INSERT INTO workouts (id, started_at, ended_at, payload_json, raw_record_id)
       VALUES (?, ?, ?, ?, 1)`,
      [workout.id, workout.startedAt, workout.endedAt, JSON.stringify(workout)],
    );
    const query = new SqliteHealthQuery(database);
    const jsonOutput = join(directory, "exports", "with-workouts.json");

    expect(
      await exportToNewFile(query, {
        endAt: "2026-09-02T00:00:00.000Z",
        format: "json",
        includeWorkouts: true,
        outputPath: jsonOutput,
        startAt: "2026-09-01T00:00:00.000Z",
      }),
    ).toEqual({ records: 0, workouts: 1 });
    expect(JSON.parse(await readFile(jsonOutput, "utf8"))).toEqual({
      exportVersion: 1,
      metrics: [],
      range: {
        endAt: "2026-09-02T00:00:00.000Z",
        startAt: "2026-09-01T00:00:00.000Z",
      },
      workouts: [workout],
    });

    await expect(
      exportToNewFile(query, {
        endAt: "2026-09-02T00:00:00.000Z",
        format: "csv",
        includeWorkouts: true,
        outputPath: join(directory, "exports", "with-workouts.csv"),
        startAt: "2026-09-01T00:00:00.000Z",
      }),
    ).rejects.toThrow(new CliError("Workouts export requires --format json"));
  });

  test("CLI export command includes workouts count in JSON summary only with --include-workouts", async () => {
    const home = await mkdtemp(join(tmpdir(), "zepplens-cli-export-"));
    try {
      const env = {
        ...process.env,
        HOME: home,
        LOCALAPPDATA: join(home, "AppData", "Local"),
        USERPROFILE: home,
        XDG_DATA_HOME: join(home, ".local", "share"),
      };
      const paths = applicationDataPaths({ env, homeDirectory: home, platform: process.platform });
      const opened = await openWritableDatabase(paths.database, paths.backupDirectory);
      {
        using database = opened.database;
        database.run(
          `INSERT INTO raw_records
            (source, endpoint, fetched_at, payload_json, payload_sha256)
           VALUES ('zepp', '/workouts', '2026-09-01T00:00:00.000Z', '{}', ?)`,
          ["0".repeat(64)],
        );
        const workout = {
          ascentMeters: null,
          averageHeartRate: 140,
          caloriesKcal: 250,
          descentMeters: null,
          detailHeartRate: null,
          detailState: "unsupported" as const,
          distanceMeters: 4_000,
          durationSeconds: 1_500,
          endedAt: "2026-09-01T06:25:00.000Z",
          id: "a".repeat(64),
          maximumHeartRate: 162,
          sport: "running",
          startedAt: "2026-09-01T06:00:00.000Z",
        };
        database.run(
          `INSERT INTO workouts (id, started_at, ended_at, payload_json, raw_record_id)
           VALUES (?, ?, ?, ?, 1)`,
          [workout.id, workout.startedAt, workout.endedAt, JSON.stringify(workout)],
        );
      }
      const entry = join(import.meta.dir, "index.ts");
      const defaultPath = join(home, "default.json");
      const defaultRun = Bun.spawnSync(
        [
          process.execPath,
          entry,
          "export",
          "--from",
          "2026-09-01",
          "--to",
          "2026-09-01",
          "--format",
          "json",
          "--output",
          defaultPath,
        ],
        { env, stdin: "ignore" },
      );
      expect(defaultRun.exitCode).toBe(0);
      expect(JSON.parse(defaultRun.stdout.toString())).toEqual({
        format: "json",
        path: defaultPath,
        records: 0,
      });

      const workoutsPath = join(home, "workouts.json");
      const workoutsRun = Bun.spawnSync(
        [
          process.execPath,
          entry,
          "export",
          "--from",
          "2026-09-01",
          "--to",
          "2026-09-01",
          "--format",
          "json",
          "--output",
          workoutsPath,
          "--include-workouts",
        ],
        { env, stdin: "ignore" },
      );
      expect(workoutsRun.exitCode).toBe(0);
      expect(JSON.parse(workoutsRun.stdout.toString())).toEqual({
        format: "json",
        path: workoutsPath,
        records: 0,
        workouts: 1,
      });

      const csvReject = Bun.spawnSync(
        [
          process.execPath,
          entry,
          "export",
          "--from",
          "2026-09-01",
          "--to",
          "2026-09-01",
          "--format",
          "csv",
          "--include-workouts",
        ],
        { env, stdin: "ignore" },
      );
      expect(csvReject.exitCode).toBe(1);
      expect(csvReject.stderr.toString().trim()).toBe("Workouts export requires --format json");
    } finally {
      await rm(home, { force: true, recursive: true });
    }
  });
});
