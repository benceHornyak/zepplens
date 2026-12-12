import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPipedApiToken } from "./serve-token-options";

const entry = join(import.meta.dir, "index.ts");

function freePort(): number {
  const probe = Bun.serve({ fetch: () => new Response(), hostname: "127.0.0.1", port: 0 });
  const { port } = probe;
  probe.stop(true);
  if (port === undefined) throw new Error("No free port");
  return port;
}

describe("readPipedApiToken", () => {
  test("reads one bounded token line without trailing newline", async () => {
    const validToken = "test-only-api-token-0123456789abcdef";
    await expect(readPipedApiToken(new Blob([`${validToken}\r\n`]).stream())).resolves.toBe(
      validToken,
    );
    await expect(readPipedApiToken(new Blob([`${validToken}\n`]).stream())).resolves.toBe(
      validToken,
    );
    await expect(readPipedApiToken(new Blob([validToken]).stream())).resolves.toBe(validToken);
    const maxToken = "a".repeat(1_024);
    await expect(readPipedApiToken(new Blob([maxToken]).stream())).resolves.toBe(maxToken);
  });

  test("rejects interactive, empty, short, multiline, oversized, and invalid UTF-8 input without echoing", async () => {
    const validToken = "test-only-api-token-0123456789abcdef";
    await expect(readPipedApiToken(new Blob([validToken]).stream(), true)).rejects.toThrow(
      "Dashboard API token must be piped through standard input",
    );

    for (const empty of ["", "\n", "\r\n", `${" ".repeat(32)}\n`]) {
      await expect(readPipedApiToken(new Blob([empty]).stream())).rejects.toThrow(
        "Dashboard API token must not be empty",
      );
    }

    const shortSecret = "test-only-short-31-bytes-012345";
    expect(new TextEncoder().encode(shortSecret).byteLength).toBe(31);
    const shortError = await readPipedApiToken(new Blob([`${shortSecret}\n`]).stream()).catch(
      (error: unknown) => error,
    );
    expect(shortError).toBeInstanceOf(Error);
    expect((shortError as Error).message).toBe(
      "Dashboard API token must be at least 32 UTF-8 bytes",
    );
    expect((shortError as Error).message).not.toContain(shortSecret);

    const multilineSecret = `${validToken}\nsecond-line-value`;
    const multilineError = await readPipedApiToken(new Blob([multilineSecret]).stream()).catch(
      (error: unknown) => error,
    );
    expect(multilineError).toBeInstanceOf(Error);
    expect((multilineError as Error).message).toBe(
      "Dashboard API token must contain exactly one line",
    );
    expect((multilineError as Error).message).not.toContain(validToken);

    await expect(readPipedApiToken(new Blob(["x".repeat(1_025)]).stream())).rejects.toThrow(
      "Dashboard API token must not exceed 1024 bytes",
    );
    await expect(
      readPipedApiToken(new Blob([new Uint8Array([0xff, 0xfe])]).stream()),
    ).rejects.toThrow("Dashboard API token must be valid UTF-8");
  });
});

describe("zepplens serve --api-token-stdin", () => {
  test("protects dashboard API routes with the piped bearer token while leaving SPA HTML accessible", async () => {
    const home = await mkdtemp(join(tmpdir(), "zepplens-serve-token-"));
    const env = {
      ...process.env,
      HOME: home,
      LOCALAPPDATA: join(home, "AppData", "Local"),
      USERPROFILE: home,
      XDG_DATA_HOME: join(home, ".local", "share"),
    };
    const apiToken = "test-only-piped-dashboard-token-0123456789";
    const port = freePort();

    const child = Bun.spawn(
      [process.execPath, entry, "serve", "--port", String(port), "--api-token-stdin"],
      {
        env,
        stderr: "pipe",
        stdin: new TextEncoder().encode(`${apiToken}\n`),
        stdout: "pipe",
      },
    );
    try {
      const deadline = Date.now() + 10_000;
      let authorized: Response | undefined;
      while (Date.now() < deadline) {
        if (child.exitCode !== null) {
          throw new Error(
            `serve exited early (${child.exitCode}): ${await new Response(child.stderr).text()}`,
          );
        }
        try {
          const response = await fetch(`http://127.0.0.1:${port}/api/v1/status`, {
            headers: { authorization: `Bearer ${apiToken}` },
          });
          if (response.status === 200) {
            authorized = response;
            break;
          }
        } catch {
          // Server not yet listening.
        }
        await Bun.sleep(50);
      }
      if (!authorized) throw new Error("Timed out waiting for serve");
      expect(authorized.status).toBe(200);
      expect(await authorized.json()).toEqual({
        counts: { coverage: 0, metrics: 0, rawRecords: 0 },
        lastSync: null,
        network: { exposure: "loopback" },
      });

      const unauthenticated = await fetch(`http://127.0.0.1:${port}/api/v1/status`);
      expect(unauthenticated.status).toBe(401);
      expect(unauthenticated.headers.get("www-authenticate")).toBe("Bearer");

      const page = await fetch(`http://127.0.0.1:${port}/`);
      expect(page.status).toBe(200);
      expect(page.headers.get("content-type")).toContain("text/html");
    } finally {
      child.kill("SIGTERM");
      await child.exited;
      await rm(home, { force: true, recursive: true });
    }
  });

  test("rejects a short piped token with a clean error and never echoes the secret", async () => {
    const shortToken = "test-only-too-short-secret";
    const result = Bun.spawnSync([process.execPath, entry, "serve", "--api-token-stdin"], {
      stdin: new TextEncoder().encode(`${shortToken}\n`),
    });
    expect(result.exitCode).toBe(1);
    const stderr = result.stderr.toString();
    expect(stderr).toContain("Dashboard API token must be at least 32 UTF-8 bytes");
    expect(stderr).not.toContain(shortToken);
  });
});
