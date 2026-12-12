import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EncryptedFileSecretStore, EncryptedSecretStoreError } from "./encrypted-file-secret-store";

const passphrase = "fixture passphrase with sufficient entropy";
const secret = "fixture-token-never-written-in-plaintext";

describe("EncryptedFileSecretStore", () => {
  test("round-trips an AES-GCM encrypted secret in an owner-only file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-encrypted-secret-"));
    const path = join(directory, "nested", "credential.enc.json");
    const store = new EncryptedFileSecretStore(path, passphrase);

    expect(await store.load()).toBeNull();
    await store.save(secret);

    const source = await readFile(path, "utf8");
    expect(source).not.toContain(secret);
    expect(source).not.toContain(passphrase);
    expect(JSON.parse(source)).toMatchObject({
      algorithm: "PBKDF2-SHA256+A256GCM",
      iterations: 600_000,
      version: 1,
    });
    expect(await store.load()).toBe(secret);
    if (process.platform !== "win32") {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }

    await store.delete();
    expect(await store.load()).toBeNull();
  });

  test("fails with a fixed redacted error for a wrong passphrase or malformed file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-encrypted-secret-"));
    const path = join(directory, "credential.enc.json");
    await new EncryptedFileSecretStore(path, passphrase).save(secret);

    const wrong = new EncryptedFileSecretStore(path, "different passphrase long enough");
    await expect(wrong.load()).rejects.toThrow("Encrypted credential could not be decrypted");

    await Bun.write(path, JSON.stringify({ version: 1, ciphertext: secret }));
    try {
      await new EncryptedFileSecretStore(path, passphrase).load();
      throw new Error("expected invalid encrypted store");
    } catch (error) {
      expect(error).toBeInstanceOf(EncryptedSecretStoreError);
      expect((error as Error).message).not.toContain(secret);
    }
  });

  test("rejects weak configuration and empty secrets before writing", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-encrypted-secret-"));
    const path = join(directory, "credential.enc.json");

    expect(() => new EncryptedFileSecretStore(path, "too short")).toThrow(
      "Passphrase must be at least 16 UTF-8 bytes",
    );
    await expect(new EncryptedFileSecretStore(path, passphrase).save("  ")).rejects.toThrow(
      "Credential is empty",
    );
  });
});
