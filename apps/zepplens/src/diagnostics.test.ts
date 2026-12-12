import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { chmod, copyFile, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JsonAuthMetadataStore, openWritableDatabase } from "@zepplens/infrastructure";
import { collectDiagnostics } from "./diagnostics";

const accountId = "100000001";

async function temporaryPaths(): Promise<{
  authMetadata: string;
  database: string;
  directory: string;
}> {
  const directory = await mkdtemp(join(tmpdir(), "zepplens-diagnostics-"));
  return {
    authMetadata: join(directory, "auth.json"),
    database: join(directory, "zepplens.sqlite3"),
    directory,
  };
}

async function createArchive(path: string, directory: string): Promise<void> {
  const opened = await openWritableDatabase(path, join(directory, "backups"));
  opened.database.transaction(() => {
    for (let index = 0; index < 2_000; index += 1) {
      opened.database.run(
        "INSERT INTO sync_runs VALUES (?, 'zepp', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:01.000Z', 'succeeded', NULL)",
        [`run-${index}`],
      );
    }
  })();
  opened.database.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  opened.database.close();
}

describe("collectDiagnostics", () => {
  test("reports absent files with the compatible fields", async () => {
    const paths = await temporaryPaths();
    expect(await collectDiagnostics(paths)).toEqual({
      authMetadataExists: false,
      authMetadataStatus: "absent",
      databaseProblem: null,
      databaseStatus: "absent",
    });
  });

  test("reports valid metadata and a readable archive without account details", async () => {
    const paths = await temporaryPaths();
    await new JsonAuthMetadataStore(paths.authMetadata).save({
      accountId,
      regionOrigin: "https://api-mifit-de2.zepp.com",
      verifiedAt: "2026-10-19T00:00:00.000Z",
    });
    await createArchive(paths.database, paths.directory);

    const diagnostics = await collectDiagnostics(paths);
    expect(diagnostics).toEqual({
      authMetadataExists: true,
      authMetadataStatus: "ok",
      databaseProblem: null,
      databaseStatus: "ok",
    });
    expect(JSON.stringify(diagnostics)).not.toContain(accountId);
  });

  test("flags corrupt authentication metadata as invalid", async () => {
    const paths = await temporaryPaths();
    await writeFile(paths.authMetadata, JSON.stringify({ accountId }));

    const diagnostics = await collectDiagnostics(paths);
    expect(diagnostics.authMetadataExists).toBe(true);
    expect(diagnostics.authMetadataStatus).toBe("invalid");
    expect(JSON.stringify(diagnostics)).not.toContain(accountId);
  });

  test("names why an archive is invalid and leaves the file unchanged", async () => {
    const paths = await temporaryPaths();
    await createArchive(paths.database, paths.directory);
    const original = join(paths.directory, "original.sqlite3");
    await copyFile(paths.database, original);

    const cases: Array<[string, () => Promise<void>, string]> = [
      ["not a database", () => writeFile(paths.database, "text\n".repeat(300)), "corrupt"],
      [
        "truncated",
        async () => writeFile(paths.database, (await readFile(original)).subarray(0, 50_000)),
        "corrupt",
      ],
      [
        "damaged page",
        async () => {
          const bytes = await readFile(original);
          bytes.fill(0xff, 4_096 + 8, 4_096 + 2_008);
          await writeFile(paths.database, bytes);
        },
        "corrupt",
      ],
      [
        "newer schema",
        async () => {
          await copyFile(original, paths.database);
          using database = new Database(paths.database);
          database.exec("PRAGMA user_version = 99");
        },
        "newer_schema",
      ],
      [
        "history drift",
        async () => {
          await copyFile(original, paths.database);
          using database = new Database(paths.database);
          database.exec("UPDATE schema_migrations SET name = 'x' WHERE version = 2");
        },
        "migration_history_mismatch",
      ],
    ];

    for (const [name, prepare, problem] of cases) {
      await prepare();
      const before = await readFile(paths.database);
      const diagnostics = await collectDiagnostics(paths);
      expect({ name, ...diagnostics }).toEqual({
        authMetadataExists: false,
        authMetadataStatus: "absent",
        databaseProblem: problem,
        databaseStatus: "invalid",
        name,
      } as never);
      expect(Buffer.compare(await readFile(paths.database), before)).toBe(0);
    }
  });

  const canRevokeOwnAccess = process.platform !== "win32" && process.getuid?.() !== 0;

  test.skipIf(!canRevokeOwnAccess)(
    "reports a permission-blocked archive as inaccessible, not corrupt",
    async () => {
      const paths = await temporaryPaths();
      await createArchive(paths.database, paths.directory);
      await chmod(paths.database, 0o000);
      try {
        const diagnostics = await collectDiagnostics(paths);
        expect(diagnostics.databaseStatus).toBe("invalid");
        expect(diagnostics.databaseProblem).toBe("inaccessible");
      } finally {
        await chmod(paths.database, 0o600);
      }
      expect((await collectDiagnostics(paths)).databaseProblem).toBeNull();
    },
  );

  test("reports an archive locked by another connection as busy without a long wait", async () => {
    const paths = await temporaryPaths();
    await createArchive(paths.database, paths.directory);
    const before = await readFile(paths.database);
    const holder = new Database(paths.database);
    try {
      holder.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;");
      holder.query("SELECT COUNT(*) FROM sync_runs").get();

      const started = performance.now();
      const diagnostics = await collectDiagnostics(paths);
      expect(performance.now() - started).toBeLessThan(2_000);
      expect(diagnostics.databaseStatus).toBe("invalid");
      expect(diagnostics.databaseProblem).toBe("busy");
    } finally {
      holder.close();
    }
    expect(Buffer.compare(await readFile(paths.database), before)).toBe(0);
    expect((await collectDiagnostics(paths)).databaseProblem).toBeNull();
  });

  test("reports an empty archive file as unreadable without touching the WAL beside it", async () => {
    const paths = await temporaryPaths();
    await writeFile(paths.database, "");
    const wal = Buffer.from("wal content that must survive diagnostics");
    await writeFile(`${paths.database}-wal`, wal);

    const diagnostics = await collectDiagnostics(paths);

    expect(diagnostics.databaseStatus).toBe("invalid");
    expect(diagnostics.databaseProblem).toBe("unreadable");
    expect((await readFile(paths.database)).length).toBe(0);
    expect(Buffer.compare(await readFile(`${paths.database}-wal`), wal)).toBe(0);
  });
});
