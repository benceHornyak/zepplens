import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AuthenticationError,
  type AuthMetadata,
  CompleteAuthentication,
  type CredentialCandidate,
  VerifyStoredAuthentication,
} from "@zepplens/application";
import { type LoginHandoffSession, startLoginHandoffServer } from "@zepplens/http";
import {
  EncryptedFileSecretStore,
  FileAuthenticationWriteLock,
  JsonAuthMetadataStore,
  ZeppAuthProbe,
} from "@zepplens/infrastructure";
import { type RunLoginDependencies, readPipedCredential, runLoginCommand } from "./login-command";

const candidate: CredentialCandidate = {
  accountId: "account_42",
  accessToken: "fixture-token-never-print",
  regionOrigin: "https://api-mifit-us3.zepp.com",
};
const metadata: AuthMetadata = {
  accountId: candidate.accountId,
  regionOrigin: candidate.regionOrigin,
  verifiedAt: "2026-09-01T12:00:00.000Z",
};

describe("runLoginCommand", () => {
  test.each(["--email", "--credential-stdin"])(
    "clean profile verifies %s and reloads after a rejected replacement",
    async (mode) => {
      const root = await mkdtemp(join(tmpdir(), "zepplens-credential-test-"));
      try {
        const now = () => new Date(metadata.verifiedAt);
        const probe = new ZeppAuthProbe({
          now,
          userAgent: "test",
          fetch: async (_, init) =>
            new Response("[]", {
              status:
                new Headers(init.headers).get("apptoken") === candidate.accessToken ? 200 : 401,
            }),
        });
        // Reopen isolated stores on each invocation, without accessing the user's keychain.
        const run = (input?: CredentialCandidate, guided = false) => {
          const stores = {
            metadata: new JsonAuthMetadataStore(join(root, "auth.json")),
            secrets: new EncryptedFileSecretStore(
              join(root, "test.enc"),
              "fixture-passphrase-only",
            ),
            probe,
          };
          const complete = new CompleteAuthentication({
            ...stores,
            now,
            lock: new FileAuthenticationWriteLock(join(root, "auth.lock")),
          });
          const args = [input ? mode : "--check"];
          if (guided) args.push("--open");
          return runLoginCommand(
            args,
            {
              ...fakes([], []),
              emailSignIn: async () => {
                if (!input || mode !== "--email") throw new Error("Unexpected prompt");
                return input;
              },
              readCredential: () =>
                readPipedCredential(new Blob([`${JSON.stringify(input)}\n`]).stream(), false),
              complete: (value, signal) => complete.execute(value, signal),
              verifyStored: (signal) => new VerifyStoredAuthentication(stores).execute(signal),
              startHandoff: (onHar, verified) =>
                startLoginHandoffServer({
                  onHar,
                  resume: !!verified,
                  sync: async () => {
                    throw new Error("sync needs explicit consent");
                  },
                }),
              openBrowser: async (url) => {
                const html = await (await fetch(url)).text();
                expect(html).not.toContain(candidate.accessToken);
                expect(html).not.toContain(candidate.accountId);
                const path = html.match(/let path = "(\/setup\/[^"]+)"/)?.[1];
                if (!path) throw new Error("Expected an authorized setup page");
                const origin = new URL(url).origin;
                const post = (action: string) =>
                  fetch(new URL(path, origin), {
                    method: "POST",
                    headers: { origin, "x-setup-action": action },
                  });
                expect(await (await post("progress")).json()).toMatchObject({ phase: "ready" });
                expect((await post("finish")).status).toBe(200);
              },
            },
            undefined,
            "setup",
          );
        };
        await expect(run()).rejects.toThrow("No stored Zepp authentication");
        expect(await run(candidate, true)).toEqual(metadata);
        await expect(run({ ...candidate, accessToken: "fixture-rejected" })).rejects.toThrow(
          "Zepp rejected",
        );
        expect(await run()).toEqual(metadata);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );
  test("piped first login verifies the credential without file, browser or stored session", async () => {
    for (const command of ["login", "setup"] as const) {
      const calls: string[] = [],
        output: string[] = [];
      expect(
        await runLoginCommand(["--credential-stdin"], fakes(calls, output), undefined, command),
      ).toEqual(metadata);
      expect(calls).toEqual(["read-credential", "complete"]);
      expect(output).toEqual([`Connected to Zepp region ${metadata.regionOrigin}.`]);
    }
  });

  test("failed piped login does not report success or open the browser", async () => {
    const calls: string[] = [],
      output: string[] = [];
    const deps = fakes(calls, output);
    deps.complete = async () => {
      throw new AuthenticationError("credentials_rejected", "Rejected");
    };
    await expect(runLoginCommand(["--credential-stdin"], deps)).rejects.toThrow("Rejected");
    expect(calls).toEqual(["read-credential"]);
    expect(output).toEqual([]);
  });

  test("setup --open passes only verified sessions to the guided sync flow", async () => {
    const calls: string[] = [];
    const deps = fakes(calls, []);
    deps.startHandoff = (_, verified) => {
      expect(verified).toEqual(metadata);
      return {
        cancel() {},
        completed: Promise.resolve(),
        pageUrl: "http://127.0.0.1:54321/login/state",
        stop: async () => {},
        submitUrl: "",
      };
    };
    expect(await runLoginCommand(["--open"], deps, undefined, "setup")).toEqual(metadata);
    expect(calls).toEqual(["verify-stored", "open:http://127.0.0.1:54321/login/state"]);
    for (const args of [
      ["--credential-stdin", "--open"],
      ["--open", "--credential-stdin"],
    ]) {
      calls.length = 0;
      expect(await runLoginCommand(args, deps, undefined, "setup")).toEqual(metadata);
      expect(calls).toEqual([
        "read-credential",
        "complete",
        "open:http://127.0.0.1:54321/login/state",
      ]);
    }
  });

  test("setup reuses a verified session without opening a browser or writing credentials", async () => {
    const calls: string[] = [];
    expect(await runLoginCommand([], fakes(calls, []), undefined, "setup")).toEqual(metadata);
    expect(calls).toEqual(["verify-stored"]);
  });

  test("setup reconnects only for missing or rejected sessions", async () => {
    for (const code of ["not_authenticated", "credentials_rejected"] as const) {
      const calls: string[] = [];
      const deps = fakes(calls, []);
      deps.verifyStored = async () => {
        throw new AuthenticationError(code, "unavailable");
      };
      await runLoginCommand(["--open"], deps, undefined, "setup");
      expect(calls).toContain("start");
      expect(calls).toContain("complete");
    }
  });

  test("setup never prompts on service or storage failure, cancellation, or explicit checks", async () => {
    for (const error of [
      new AuthenticationError("service_unavailable", "offline"),
      new Error("locked"),
      new AuthenticationError("cancelled", "cancelled"),
      new AuthenticationError("credentials_rejected", "rejected"),
    ]) {
      const calls: string[] = [];
      const deps = fakes(calls, []);
      deps.verifyStored = async () => {
        throw error;
      };
      const args = error.message === "rejected" ? ["--check"] : [];
      await expect(runLoginCommand(args, deps, undefined, "setup")).rejects.toBe(error);
      expect(calls).toEqual([]);
    }
  });

  test("imports an explicitly provided HAR and reports only non-secret metadata", async () => {
    const calls: string[] = [];
    const output: string[] = [];
    const dependencies = fakes(calls, output);

    const result = await runLoginCommand(["--har", "/safe/export.har"], dependencies);

    expect(result).toEqual(metadata);
    expect(calls).toEqual(["read:/safe/export.har", "extract", "complete"]);
    expect(output.join("\n")).not.toContain("account_42");
    expect(output.join("\n")).not.toContain(candidate.accessToken);
    expect(output.join("\n")).toContain("Delete the HAR file");
  });

  test("opens a temporary browser handoff and always stops it", async () => {
    const calls: string[] = [];
    const output: string[] = [];
    const dependencies = fakes(calls, output);

    const result = await runLoginCommand([], dependencies);

    expect(result).toEqual(metadata);
    expect(calls).toEqual([
      "start",
      "open:http://127.0.0.1:54321/login/state",
      "extract",
      "complete",
      "stop",
    ]);
    expect(output.join("\n")).not.toContain(candidate.accessToken);
  });

  test("waits for the handoff server to shut down before returning", async () => {
    const calls: string[] = [];
    const dependencies = fakes(calls, []);
    const startHandoff = dependencies.startHandoff;
    const stopped = Promise.withResolvers<void>();
    dependencies.startHandoff = (...args) => ({
      ...startHandoff(...args),
      stop: () => {
        calls.push("stop");
        return stopped.promise;
      },
    });

    let returned = false;
    const command = runLoginCommand([], dependencies).then((value) => {
      returned = true;
      return value;
    });
    await Bun.sleep(10);
    expect(calls.at(-1)).toBe("stop");
    expect(returned).toBe(false);

    stopped.resolve();
    await expect(command).resolves.toEqual(metadata);
  });

  test("delivers the verification failure page through the real handoff server", async () => {
    const browser = submittingBrowser();
    const dependencies: RunLoginDependencies = {
      ...fakes([], []),
      complete: async () => {
        throw new Error("No usable Zepp API credential was found");
      },
      openBrowser: browser.open,
      startHandoff: (onHar) => startLoginHandoffServer({ onHar, timeoutMs: 60_000 }),
    };

    const command = runLoginCommand([], dependencies);
    command.catch(() => undefined);
    const response = await browser.response();

    expect(response.status).toBe(422);
    expect(await response.text()).toBe("Zepp credential verification failed");
    await expect(withinMs(command, 1_000)).rejects.toThrow(
      "No usable Zepp API credential was found",
    );
    await expect(fetch(browser.pageUrl())).rejects.toThrow();
  });

  test("delivers the success page through the real handoff server", async () => {
    const browser = submittingBrowser();
    const output: string[] = [];
    const dependencies: RunLoginDependencies = {
      ...fakes([], output),
      openBrowser: browser.open,
      startHandoff: (onHar) => startLoginHandoffServer({ onHar, timeoutMs: 60_000 }),
    };

    const command = runLoginCommand([], dependencies);
    const response = await browser.response();

    expect(response.status).toBe(200);
    expect(await response.text()).toContain("ZeppLens connected");
    await expect(withinMs(command, 1_000)).resolves.toEqual(metadata);
    expect(output.join("\n")).toContain("Connected to Zepp region");
    await expect(fetch(browser.pageUrl())).rejects.toThrow();
  });

  test("force-stops a slow shutdown drain when interrupted", async () => {
    const controller = new AbortController();
    const browser = submittingBrowser();
    let stalled: Bun.Socket<undefined> | undefined;
    const output: string[] = [];
    const dependencies: RunLoginDependencies = {
      ...fakes([], output),
      openBrowser: async (url) => {
        stalled = await openStalledUpload(new URL(url.replace("/login/", "/callback/")));
        await browser.open(url);
      },
      startHandoff: (onHar) =>
        startLoginHandoffServer({ drainTimeoutMs: 30_000, onHar, timeoutMs: 60_000 }),
    };

    const command = runLoginCommand([], dependencies, controller.signal);
    const response = await browser.response();
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("ZeppLens connected");
    await Bun.sleep(50);
    controller.abort();

    try {
      await expect(withinMs(command, 1_000)).resolves.toEqual(metadata);
      expect(output.join("\n")).toContain("Connected to Zepp region");
      await expect(fetch(browser.pageUrl())).rejects.toThrow();
    } finally {
      stalled?.end();
    }
  });

  test("checks stored authentication without starting another login", async () => {
    const calls: string[] = [];
    const output: string[] = [];

    const result = await runLoginCommand(["--check"], fakes(calls, output));

    expect(result).toEqual(metadata);
    expect(calls).toEqual(["verify-stored"]);
    expect(output.join("\n")).toContain("Stored Zepp authentication is valid");
    expect(output.join("\n")).not.toContain("account_42");
    expect(output.join("\n")).not.toContain(candidate.accessToken);
  });

  test("cancels the browser handoff when aborted", async () => {
    const controller = new AbortController();
    const calls: string[] = [];
    const dependencies = fakes(calls, []);
    dependencies.openBrowser = async () => controller.abort();

    await expect(runLoginCommand([], dependencies, controller.signal)).rejects.toThrow(
      "Login attempt was cancelled",
    );
    expect(calls).toContain("cancel");
    expect(calls.at(-1)).toBe("stop");
  });

  test("rejects ambiguous arguments without reading files or starting a server", async () => {
    const calls: string[] = [];
    await expect(runLoginCommand(["--har"], fakes(calls, []))).rejects.toThrow(
      "Usage: zepplens login [--email | --credential-stdin | --har <path> | --check]",
    );
    expect(calls).toEqual([]);
  });
});

/** Acts like the system browser: submits the form without blocking openBrowser. */
function submittingBrowser() {
  let pageUrl = "";
  const submitted = Promise.withResolvers<Response>();
  return {
    open: async (url: string) => {
      pageUrl = url;
      const origin = new URL(url).origin;
      const body = new FormData();
      body.set(
        "har",
        new File(['{"log":{"entries":[]}}'], "zepp.har", { type: "application/json" }),
      );
      fetch(url.replace("/login/", "/callback/"), {
        body,
        headers: { origin },
        method: "POST",
      }).then(submitted.resolve, submitted.reject);
    },
    pageUrl: () => pageUrl,
    response: () => submitted.promise,
  };
}

/** An upload that sends headers and never finishes its body, holding a graceful stop open. */
async function openStalledUpload(url: URL): Promise<Bun.Socket<undefined>> {
  const stalled = await Bun.connect({
    hostname: url.hostname,
    port: Number(url.port),
    socket: { data: () => undefined },
  });
  stalled.write(
    `POST ${url.pathname} HTTP/1.1\r\nHost: ${url.host}\r\nOrigin: ${url.origin}\r\n` +
      "Content-Type: multipart/form-data; boundary=x\r\nContent-Length: 4096\r\n\r\n--x\r\n",
  );
  await Bun.sleep(50);
  return stalled;
}

function withinMs<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    Bun.sleep(ms).then(() => {
      throw new Error(`Did not settle within ${ms} ms`);
    }),
  ]);
}

function fakes(calls: string[], output: string[]): RunLoginDependencies {
  return {
    emailSignIn: async () => {
      calls.push("email");
      return candidate;
    },
    complete: async (value) => {
      calls.push("complete");
      expect(value).toEqual(candidate);
      return metadata;
    },
    extractCredential: () => {
      calls.push("extract");
      return candidate;
    },
    openBrowser: async (url) => {
      calls.push(`open:${url}`);
    },
    readCredential: async () => {
      calls.push("read-credential");
      return candidate;
    },
    readHar: async (path) => {
      calls.push(`read:${path}`);
      return { fixture: true };
    },
    startHandoff: (onHar) => {
      calls.push("start");
      const controller = new AbortController();
      const completion = Promise.resolve()
        .then(() => onHar({ fixture: true }, controller.signal))
        .then(() => undefined);
      let cancelled = false;
      return {
        cancel: () => {
          calls.push("cancel");
          cancelled = true;
          controller.abort();
        },
        completed: completion.then(() => {
          if (cancelled) throw new Error("Login attempt was cancelled");
        }),
        pageUrl: "http://127.0.0.1:54321/login/state",
        stop: async () => {
          calls.push("stop");
        },
        submitUrl: "http://127.0.0.1:54321/callback/state",
      } satisfies LoginHandoffSession;
    },
    verifyStored: async () => {
      calls.push("verify-stored");
      return metadata;
    },
    write: (message) => output.push(message),
  };
}
