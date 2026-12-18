import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import {
  ArchiveInUseError,
  ArchiveRestoreLock,
  openWritableDatabase,
} from "@zepplens/infrastructure";
import { createZeppLensMcpServer, noArchiveMessage } from "@zepplens/mcp";
import { CliError } from "./cli";
import { openMcpArchive } from "./mcp-archive";

async function archivePaths() {
  const root = join(await mkdtemp(join(tmpdir(), "zepplens-mcp-")), "ZeppLens");
  return {
    backupDirectory: join(root, "backups"),
    database: join(root, "zepplens.sqlite3"),
    databaseLock: join(root, "database.lock"),
    root,
  };
}

async function connect(archive: Awaited<ReturnType<typeof openMcpArchive>>) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createZeppLensMcpServer(() => archive.query());
  const client = new Client({ name: "zepplens-mcp-archive-test", version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return {
    client,
    async [Symbol.asyncDispose]() {
      await client.close();
      await server.close();
    },
  };
}

describe("openMcpArchive", () => {
  test("starts before the first sync, then reads the archive once it exists", async () => {
    const paths = await archivePaths();
    using archive = await openMcpArchive(paths);
    await using session = await connect(archive);

    const before = await session.client.callTool({ name: "health_status" });
    expect(before.isError).toBe(true);
    expect(before.content).toEqual([{ text: noArchiveMessage, type: "text" }]);
    expect(await Bun.file(paths.database).exists()).toBe(false);

    const created = await openWritableDatabase(paths.database, paths.backupDirectory);
    created.database.close();

    const after = await session.client.callTool({ name: "health_status" });
    expect(after.isError).toBeFalsy();
    expect(after.structuredContent).toEqual({
      counts: { coverage: 0, metrics: 0, rawRecords: 0 },
      lastSync: null,
    });
    // Once open it holds the reader registration, so restore cannot swap the file underneath it.
    await expect(
      new ArchiveRestoreLock(paths).runExclusive(async () => undefined),
    ).rejects.toBeInstanceOf(ArchiveInUseError);
  });

  test("holds an existing archive open from startup and releases it on dispose", async () => {
    const paths = await archivePaths();
    const created = await openWritableDatabase(paths.database, paths.backupDirectory);
    created.database.close();
    {
      using archive = await openMcpArchive(paths);
      expect(await archive.query()).not.toBeNull();
      await expect(
        new ArchiveRestoreLock(paths).runExclusive(async () => undefined),
      ).rejects.toBeInstanceOf(ArchiveInUseError);
    }
    expect(await new ArchiveRestoreLock(paths).runExclusive(async () => "restored")).toBe(
      "restored",
    );
  });

  test("treats an empty archive file as not synced yet", async () => {
    const paths = await archivePaths();
    await mkdir(paths.root, { recursive: true });
    await writeFile(paths.database, "");
    using archive = await openMcpArchive(paths);
    expect(await archive.query()).toBeNull();
  });

  test("fails startup with a user-facing message for an unreadable archive", async () => {
    const paths = await archivePaths();
    await mkdir(paths.root, { recursive: true });
    await writeFile(paths.database, "not a sqlite database at all, just text".repeat(20));
    const failure = openMcpArchive(paths);
    await expect(failure).rejects.toBeInstanceOf(CliError);
    await expect(failure).rejects.toThrow("The local archive is unreadable or corrupt");
  });
});
