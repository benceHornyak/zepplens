import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { AuthMetadata, AuthMetadataStore } from "@zepplens/application";
import { isValidZeppAccountId } from "./credential-validation";
import { validateRegionOrigin } from "./zepp-auth-probe";

export class AuthMetadataInvalidError extends Error {
  constructor(readonly path: string) {
    super("Authentication metadata is invalid");
    this.name = "AuthMetadataInvalidError";
  }
}

export class JsonAuthMetadataStore implements AuthMetadataStore {
  readonly #path: string;

  constructor(path: string) {
    if (!path) throw new Error("Authentication metadata path is required");
    this.#path = path;
  }

  async delete(): Promise<void> {
    try {
      await unlink(this.#path);
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }
  }

  async load(): Promise<AuthMetadata | null> {
    let source: string;
    try {
      source = await readFile(this.#path, "utf8");
    } catch (error) {
      if (isMissingFile(error)) return null;
      throw error;
    }

    try {
      return parseMetadata(JSON.parse(source) as unknown);
    } catch {
      throw new AuthMetadataInvalidError(this.#path);
    }
  }

  async save(metadata: AuthMetadata): Promise<void> {
    const validated = parseMetadata(metadata);
    const directory = dirname(this.#path);
    const temporaryPath = `${this.#path}.${crypto.randomUUID()}.tmp`;
    await mkdir(directory, { mode: 0o700, recursive: true });

    try {
      await writeFile(temporaryPath, `${JSON.stringify(validated, null, 2)}\n`, {
        flag: "wx",
        mode: 0o600,
      });
      await rename(temporaryPath, this.#path);
      if (process.platform !== "win32") await chmod(this.#path, 0o600);
    } catch (error) {
      await unlink(temporaryPath).catch(() => undefined);
      throw error;
    }
  }
}

function parseMetadata(value: unknown): AuthMetadata {
  if (
    !isRecord(value) ||
    Object.keys(value).sort().join(",") !== "accountId,regionOrigin,verifiedAt"
  ) {
    throw new Error("Authentication metadata is invalid");
  }
  if (
    typeof value.accountId !== "string" ||
    !isValidZeppAccountId(value.accountId) ||
    typeof value.regionOrigin !== "string" ||
    typeof value.verifiedAt !== "string" ||
    !isIsoTimestamp(value.verifiedAt)
  ) {
    throw new Error("Authentication metadata is invalid");
  }

  return {
    accountId: value.accountId,
    regionOrigin: validateRegionOrigin(value.regionOrigin),
    verifiedAt: value.verifiedAt,
  };
}

function isIsoTimestamp(value: string): boolean {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMissingFile(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}
