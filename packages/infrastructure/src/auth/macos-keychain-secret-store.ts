import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import type { CredentialSecretStore } from "@zepplens/application";
import { awaitWithAbort } from "../network/await-with-abort";

const account = "zepp-access-token";
const chunkSize = 96;
const service = "dev.zepplens.ZeppLens";
const accountPattern = /^zepp-access-token(?:\.[0-9a-f]{32}\.[0-9]+)?$/;

function expectProgram(itemAccount: string): string {
  if (!accountPattern.test(itemAccount)) throw keychainError("write");
  return `
log_user 0
set timeout 15
gets stdin secret
spawn /usr/bin/security add-generic-password -U -s ${service} -a ${itemAccount} -w
expect {
  -exact "password data for new item: " {}
  timeout { exit 70 }
  eof { exit 71 }
}
send -- "$secret\\r"
expect {
  -exact "retype password for new item: " {}
  timeout { exit 70 }
  eof { exit 71 }
}
send -- "$secret\\r"
expect eof
catch wait result
exit [lindex $result 3]
`.trim();
}

export interface NativeCredentialProcess {
  args: readonly string[];
  command: string;
  stdin?: string;
}

export interface NativeCredentialProcessResult {
  exitCode: number;
  stderr: string;
  stdout: string;
}

export type NativeCredentialProcessRunner = (
  process: NativeCredentialProcess,
) => Promise<NativeCredentialProcessResult>;

export class MacOsKeychainSecretStore implements CredentialSecretStore {
  constructor(private readonly run: NativeCredentialProcessRunner = runNativeCredentialProcess) {}

  async save(secret: string): Promise<void> {
    if (!secret.trim()) throw new Error("Credential is empty");
    let previousManifest: KeychainManifest | null;
    try {
      previousManifest = parseManifest(await this.#readItem(account));
    } catch {
      throw keychainError("write");
    }
    const generation = randomUUID().replaceAll("-", "");
    const encoded = Buffer.from(secret, "utf8").toString("base64");
    const chunks = encoded.match(new RegExp(`.{1,${chunkSize}}`, "g")) ?? [];
    const createdAccounts: string[] = [];

    try {
      for (const [index, chunk] of chunks.entries()) {
        const chunkAccount = accountForChunk(generation, index);
        await this.#writeItem(chunkAccount, chunk);
        createdAccounts.push(chunkAccount);
      }
      await this.#writeItem(account, serializeManifest(generation, chunks.length, hash(secret)));
    } catch {
      await Promise.allSettled(createdAccounts.map((item) => this.#deleteItem(item)));
      throw keychainError("write");
    }

    if (previousManifest) {
      const cleanup = await Promise.allSettled(
        accountsForManifest(previousManifest).map((item) => this.#deleteItem(item)),
      );
      if (cleanup.some(({ status }) => status === "rejected")) throw keychainError("write");
    }
  }

  async load(): Promise<string | null> {
    const manifestValue = await this.#readItem(account);
    if (manifestValue === null) return null;
    const manifest = parseManifest(manifestValue);
    if (!manifest) throw keychainError("read");
    const encodedChunks = await Promise.all(
      accountsForManifest(manifest).map((item) => this.#readItem(item)),
    );
    if (encodedChunks.some((chunk) => chunk === null)) throw keychainError("read");
    const encoded = encodedChunks.join("");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
      throw keychainError("read");
    }
    let secret: string;
    try {
      secret = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(encoded, "base64"));
    } catch {
      throw keychainError("read");
    }
    if (!secret || hash(secret) !== manifest.sha256) throw keychainError("read");
    return secret;
  }

  async delete(): Promise<void> {
    const manifest = parseManifest(await this.#readItem(account));
    const items = [account, ...(manifest ? accountsForManifest(manifest) : [])];
    const deleted = await Promise.allSettled(items.map((item) => this.#deleteItem(item)));
    if (deleted.some(({ status }) => status === "rejected")) throw keychainError("delete");
  }

  async #deleteItem(itemAccount: string): Promise<void> {
    const result = await this.#runSafely(
      {
        args: ["delete-generic-password", "-s", service, "-a", itemAccount],
        command: "/usr/bin/security",
      },
      "delete",
    );
    if (result.exitCode !== 0 && result.exitCode !== 44) throw keychainError("delete");
  }

  async #readItem(itemAccount: string): Promise<string | null> {
    const result = await this.#runSafely(
      {
        args: ["find-generic-password", "-s", service, "-a", itemAccount, "-w"],
        command: "/usr/bin/security",
      },
      "read",
    );
    if (result.exitCode === 44) return null;
    if (result.exitCode !== 0 || result.stdout.length > 4_096) throw keychainError("read");
    return result.stdout.replace(/\r?\n$/, "");
  }

  async #writeItem(itemAccount: string, value: string): Promise<void> {
    const result = await this.#runSafely(
      {
        args: ["-c", expectProgram(itemAccount)],
        command: "/usr/bin/expect",
        stdin: `${value}\n`,
      },
      "write",
    );
    if (result.exitCode !== 0) throw keychainError("write");
  }

  async #runSafely(
    invocation: NativeCredentialProcess,
    operation: "delete" | "read" | "write",
  ): Promise<NativeCredentialProcessResult> {
    try {
      return await this.run(invocation);
    } catch {
      throw keychainError(operation);
    }
  }
}

export async function runNativeCredentialProcess(
  invocation: NativeCredentialProcess,
): Promise<NativeCredentialProcessResult> {
  const child = Bun.spawn([invocation.command, ...invocation.args], {
    env: { ...process.env, LC_ALL: "C" },
    stderr: "pipe",
    stdin: invocation.stdin === undefined ? "ignore" : "pipe",
    stdout: "pipe",
  });
  const stdin = child.stdin;
  if (invocation.stdin !== undefined && stdin) {
    stdin.write(invocation.stdin);
    stdin.end();
  }

  try {
    const [stdout, stderr, exitCode] = await awaitWithAbort(
      Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]),
      AbortSignal.timeout(20_000),
    );
    return { exitCode, stderr, stdout };
  } catch {
    child.kill();
    throw new Error("Native credential process did not complete");
  }
}

function keychainError(operation: "delete" | "read" | "write"): Error {
  return new Error(`macOS Keychain credential ${operation} failed`);
}

interface KeychainManifest {
  chunks: number;
  generation: string;
  sha256: string;
}

function serializeManifest(generation: string, chunks: number, sha256: string): string {
  return `1:${generation}:${chunks}:${sha256}`;
}

function parseManifest(value: string | null): KeychainManifest | null {
  if (value === null) return null;
  const match = /^1:([0-9a-f]{32}):([1-9]|1[0-9]|20):([0-9a-f]{64})$/.exec(value);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  return { chunks: Number(match[2]), generation: match[1], sha256: match[3] };
}

function accountsForManifest(manifest: KeychainManifest): string[] {
  return Array.from({ length: manifest.chunks }, (_, index) =>
    accountForChunk(manifest.generation, index),
  );
}

function accountForChunk(generation: string, index: number): string {
  return `${account}.${generation}.${index}`;
}

function hash(value: string): string {
  return new Bun.CryptoHasher("sha256").update(value).digest("hex");
}
