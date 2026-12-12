import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EncryptedFileSecretStore } from "@zepplens/infrastructure";
import { createSyncSecretStore } from "./sync-secret-store";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

describe("createSyncSecretStore", () => {
  test("reopens an encrypted login credential for a later sync process", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-encrypted-sync-"));
    temporaryDirectories.push(directory);
    const path = join(directory, "credential.enc.json");
    await new EncryptedFileSecretStore(path, "correct horse battery staple").save("test-token");

    const store = await createSyncSecretStore({
      encrypted: true,
      encryptedStorePath: path,
      interactive: false,
      passphraseStream: stream("correct horse battery staple\n"),
    });

    expect(await store.load()).toBe("test-token");
  });
});

function stream(value: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(value));
      controller.close();
    },
  });
}
