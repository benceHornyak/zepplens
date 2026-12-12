import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { CredentialSecretStore } from "@zepplens/application";

const algorithm = "PBKDF2-SHA256+A256GCM";
const iterations = 600_000;
const additionalData = new TextEncoder().encode("dev.zepplens.ZeppLens/zepp-access-token/v1");

interface EncryptedSecretEnvelope {
  algorithm: typeof algorithm;
  ciphertext: string;
  iterations: typeof iterations;
  iv: string;
  salt: string;
  version: 1;
}

export class EncryptedSecretStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EncryptedSecretStoreError";
  }
}

export class EncryptedFileSecretStore implements CredentialSecretStore {
  readonly #passphrase: string;
  readonly #path: string;

  constructor(path: string, passphrase: string) {
    if (!path) throw new EncryptedSecretStoreError("Encrypted credential path is required");
    const passphraseBytes = new TextEncoder().encode(passphrase);
    if (passphraseBytes.byteLength < 16) {
      throw new EncryptedSecretStoreError("Passphrase must be at least 16 UTF-8 bytes");
    }
    if (passphraseBytes.byteLength > 1_024) {
      throw new EncryptedSecretStoreError("Passphrase must be at most 1024 UTF-8 bytes");
    }
    passphraseBytes.fill(0);
    this.#path = path;
    this.#passphrase = passphrase;
  }

  async delete(): Promise<void> {
    try {
      await unlink(this.#path);
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }
  }

  async load(): Promise<string | null> {
    let source: string;
    try {
      source = await readFile(this.#path, "utf8");
    } catch (error) {
      if (isMissingFile(error)) return null;
      throw error;
    }

    try {
      const envelope = parseEnvelope(JSON.parse(source) as unknown);
      const salt = decodeBase64(envelope.salt, 16);
      const iv = decodeBase64(envelope.iv, 12);
      const ciphertext = decodeBase64(envelope.ciphertext);
      if (ciphertext.byteLength < 17 || ciphertext.byteLength > 4_096) throw new Error("size");
      const key = await deriveKey(this.#passphrase, salt);
      const plaintext = new Uint8Array(
        await crypto.subtle.decrypt(
          { additionalData, iv, name: "AES-GCM", tagLength: 128 },
          key,
          ciphertext,
        ),
      );
      try {
        const value = new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
        if (!value.trim()) throw new Error("empty");
        return value;
      } finally {
        plaintext.fill(0);
      }
    } catch {
      throw new EncryptedSecretStoreError("Encrypted credential could not be decrypted");
    }
  }

  async save(secret: string): Promise<void> {
    if (!secret.trim()) throw new EncryptedSecretStoreError("Credential is empty");
    const plaintext = new TextEncoder().encode(secret);
    if (plaintext.byteLength > 2_048) {
      plaintext.fill(0);
      throw new EncryptedSecretStoreError("Credential is too large");
    }

    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    try {
      const key = await deriveKey(this.#passphrase, salt);
      const ciphertext = new Uint8Array(
        await crypto.subtle.encrypt(
          { additionalData, iv, name: "AES-GCM", tagLength: 128 },
          key,
          plaintext,
        ),
      );
      const envelope: EncryptedSecretEnvelope = {
        algorithm,
        ciphertext: encodeBase64(ciphertext),
        iterations,
        iv: encodeBase64(iv),
        salt: encodeBase64(salt),
        version: 1,
      };
      await writePrivateFile(this.#path, `${JSON.stringify(envelope, null, 2)}\n`);
    } finally {
      plaintext.fill(0);
    }
  }
}

async function deriveKey(passphrase: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const passphraseBytes = new TextEncoder().encode(passphrase);
  try {
    const material = await crypto.subtle.importKey("raw", passphraseBytes, "PBKDF2", false, [
      "deriveKey",
    ]);
    return await crypto.subtle.deriveKey(
      { hash: "SHA-256", iterations, name: "PBKDF2", salt },
      material,
      { length: 256, name: "AES-GCM" },
      false,
      ["encrypt", "decrypt"],
    );
  } finally {
    passphraseBytes.fill(0);
  }
}

function parseEnvelope(value: unknown): EncryptedSecretEnvelope {
  if (
    !isRecord(value) ||
    Object.keys(value).sort().join(",") !== "algorithm,ciphertext,iterations,iv,salt,version" ||
    value.algorithm !== algorithm ||
    value.iterations !== iterations ||
    value.version !== 1 ||
    typeof value.ciphertext !== "string" ||
    typeof value.iv !== "string" ||
    typeof value.salt !== "string"
  ) {
    throw new Error("format");
  }
  return value as unknown as EncryptedSecretEnvelope;
}

function encodeBase64(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function decodeBase64(value: string, expectedLength?: number): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new Error("base64");
  }
  const bytes = Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
  if (expectedLength !== undefined && bytes.byteLength !== expectedLength) throw new Error("size");
  return bytes;
}

async function writePrivateFile(path: string, source: string): Promise<void> {
  const temporaryPath = `${path}.${crypto.randomUUID()}.tmp`;
  await mkdir(dirname(path), { mode: 0o700, recursive: true });
  try {
    await writeFile(temporaryPath, source, { flag: "wx", mode: 0o600 });
    await rename(temporaryPath, path);
    if (process.platform !== "win32") await chmod(path, 0o600);
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMissingFile(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}
