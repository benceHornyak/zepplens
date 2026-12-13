import { afterEach, describe, expect, test } from "bun:test";
import type { LoginHandoffSession } from "./login-handoff-server";
import { startLoginHandoffServer } from "./login-handoff-server";

const sessions: LoginHandoffSession[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.stop()));
});

describe("startLoginHandoffServer", () => {
  test("binds to loopback and serves a state-scoped no-store page", async () => {
    const session = startLoginHandoffServer({
      createState: () => "state-1",
      onHar: async () => undefined,
      timeoutMs: 60_000,
    });
    sessions.push(session);

    const url = new URL(session.pageUrl);
    expect(url.hostname).toBe("127.0.0.1");
    expect(url.pathname).toBe("/login/state-1");

    const response = await fetch(session.pageUrl);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    const html = await response.text();
    expect(html).toContain("Export a Zepp HAR file");
    expect(html).toContain("can contain your email and password as well as your session token");
    expect(html).toContain("never stores the HAR");
    expect(html).toContain("Zepp sessions eventually expire");
    expect(html).toContain("Preserve log");
    expect(html).not.toContain("--email");
    for (const input of html.match(/<input[^>]*type="file"[^>]*>/g) ?? []) {
      expect(input).toContain("aria-label=");
    }
  });

  test("accepts one same-origin HAR upload and rejects replay", async () => {
    const received: unknown[] = [];
    const session = startLoginHandoffServer({
      createState: () => "state-2",
      onHar: async (value) => {
        received.push(value);
      },
      timeoutMs: 60_000,
    });
    sessions.push(session);
    const origin = new URL(session.pageUrl).origin;

    const badHost = await fetch(session.submitUrl, {
      body: formData({ log: { entries: [] } }),
      headers: { host: "attacker.example", origin },
      method: "POST",
    });
    expect(badHost.status).toBe(400);
    expect(received).toHaveLength(0);

    const denied = await fetch(session.submitUrl, {
      body: formData({ log: { entries: [] } }),
      headers: { origin: "https://attacker.example" },
      method: "POST",
    });
    expect(denied.status).toBe(403);
    expect(received).toHaveLength(0);

    const accepted = await fetch(session.submitUrl, {
      body: formData({ log: { entries: [] } }),
      headers: { origin },
      method: "POST",
    });
    expect(accepted.status).toBe(200);
    await expect(session.completed).resolves.toBeUndefined();
    expect(received).toEqual([{ log: { entries: [] } }]);

    const replay = await fetch(session.submitUrl, {
      body: formData({ log: { entries: [] } }),
      headers: { origin },
      method: "POST",
    });
    expect(replay.status).toBe(409);
    expect(received).toHaveLength(1);
  });

  test("accepts Brave's privacy-preserving same-origin form submission", async () => {
    let called = false;
    const session = startLoginHandoffServer({
      createState: () => "state-brave",
      onHar: async () => {
        called = true;
      },
      timeoutMs: 60_000,
    });
    sessions.push(session);

    const response = await fetch(session.submitUrl, {
      body: formData({ log: { entries: [] } }),
      headers: {
        origin: "null",
        referer: session.pageUrl,
        "sec-fetch-site": "same-origin",
      },
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(called).toBe(true);
  });

  test("rejects oversized or malformed handoffs without invoking the handler", async () => {
    let called = false;
    const session = startLoginHandoffServer({
      createState: () => "state-3",
      maxBytes: 512,
      onHar: async () => {
        called = true;
      },
      timeoutMs: 60_000,
    });
    sessions.push(session);
    const origin = new URL(session.pageUrl).origin;

    const oversized = await fetch(session.submitUrl, {
      body: formData({ padding: "x".repeat(1_000) }),
      headers: { origin },
      method: "POST",
    });
    expect(oversized.status).toBe(413);

    const malformed = new FormData();
    malformed.set("har", new File(["not json"], "zepp.har", { type: "application/json" }));
    const invalid = await fetch(session.submitUrl, {
      body: malformed,
      headers: { origin },
      method: "POST",
    });
    expect(invalid.status).toBe(400);
    expect(called).toBe(false);
  });

  test("delivers the verification failure before the completed handoff shuts down", async () => {
    const session = startLoginHandoffServer({
      createState: () => "state-verify-failed",
      onHar: async () => {
        throw new Error("No usable Zepp API credential was found");
      },
      timeoutMs: 60_000,
    });
    sessions.push(session);
    const command = completeLikeLoginCommand(session);
    command.catch(() => undefined);

    const response = await fetch(session.submitUrl, {
      body: formData({ log: { entries: [] } }),
      headers: { origin: new URL(session.pageUrl).origin },
      method: "POST",
    });

    expect(response.status).toBe(422);
    expect(await response.text()).toBe("Zepp credential verification failed");
    await expect(withinMs(command, 1_000)).rejects.toThrow(
      "No usable Zepp API credential was found",
    );
    await expectServerStopped(session);
  });

  test("delivers the success page before the completed handoff shuts down", async () => {
    const session = startLoginHandoffServer({
      createState: () => "state-verify-succeeded",
      onHar: async () => undefined,
      timeoutMs: 60_000,
    });
    sessions.push(session);
    const command = completeLikeLoginCommand(session);

    const response = await fetch(session.submitUrl, {
      body: formData({ log: { entries: [] } }),
      headers: { origin: new URL(session.pageUrl).origin },
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toContain("ZeppLens connected");
    await expect(withinMs(command, 1_000)).resolves.toBeUndefined();
    await expectServerStopped(session);
  });

  test("bounds the shutdown drain when another request stalls", async () => {
    const session = startLoginHandoffServer({
      createState: () => "state-stalled",
      drainTimeoutMs: 200,
      onHar: async () => undefined,
      timeoutMs: 60_000,
    });
    sessions.push(session);
    const url = new URL(session.submitUrl);
    const stalled = await openStalledUpload(url);
    const command = completeLikeLoginCommand(session);

    const response = await fetch(session.submitUrl, {
      body: formData({ log: { entries: [] } }),
      headers: { origin: url.origin },
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toContain("ZeppLens connected");
    await expect(withinMs(command, 1_000)).resolves.toBeUndefined();
    await expectServerStopped(session);
    stalled.end();
  });

  test("force-stops at once when cancelled during the shutdown drain", async () => {
    const session = startLoginHandoffServer({
      createState: () => "state-cancel-drain",
      drainTimeoutMs: 30_000,
      onHar: async () => undefined,
      timeoutMs: 60_000,
    });
    sessions.push(session);
    const url = new URL(session.submitUrl);
    const stalled = await openStalledUpload(url);
    const response = await fetch(session.submitUrl, {
      body: formData({ log: { entries: [] } }),
      headers: { origin: url.origin },
      method: "POST",
    });
    expect(response.status).toBe(200);
    await session.completed;

    const stopping = session.stop();
    await Bun.sleep(50);
    session.cancel();

    await expect(withinMs(stopping, 1_000)).resolves.toBeUndefined();
    await expectServerStopped(session);
    stalled.end();
  });

  test("leaves no drain deadline running when the graceful stop rejects", async () => {
    const moduleUrl = new URL("./login-handoff-server.ts", import.meta.url).href;
    const script = `
      const serve = Bun.serve;
      Bun.serve = (options) => {
        const server = serve(options);
        const stop = server.stop.bind(server);
        server.stop = (force) =>
          force ? stop(true) : stop(true).then(() => { throw new Error("graceful stop failed"); });
        return server;
      };
      const { startLoginHandoffServer } = await import(${JSON.stringify(moduleUrl)});
      const session = startLoginHandoffServer({ drainTimeoutMs: 60_000, onHar: async () => undefined, timeoutMs: 120_000 });
      const data = new FormData();
      data.set("har", new File(["{}"], "zepp.har", { type: "application/json" }));
      const response = await fetch(session.submitUrl, {
        body: data,
        headers: { origin: new URL(session.pageUrl).origin },
        method: "POST",
      });
      await response.text();
      await session.completed;
      await session.stop();
      console.log("stopped " + response.status);
    `;
    const child = Bun.spawn([process.execPath, "-e", script], { stderr: "pipe", stdout: "pipe" });
    const exited = await Promise.race([child.exited, Bun.sleep(10_000).then(() => "timeout")]);
    if (exited === "timeout") child.kill();
    expect(await new Response(child.stdout).text()).toBe("stopped 200\n");
    expect(exited).toBe(0);
  }, 20_000);

  test("cancels a pending handoff explicitly", async () => {
    const session = startLoginHandoffServer({
      createState: () => "state-4",
      onHar: async () => undefined,
      timeoutMs: 60_000,
    });
    sessions.push(session);

    session.cancel();
    await expect(session.completed).rejects.toThrow("Login attempt was cancelled");
  });

  test("aborts an in-flight credential handler when cancelled", async () => {
    const started = Promise.withResolvers<AbortSignal>();
    const session = startLoginHandoffServer({
      createState: () => "state-5",
      onHar: async (_value, signal) => {
        started.resolve(signal);
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
      timeoutMs: 60_000,
    });
    sessions.push(session);
    const origin = new URL(session.pageUrl).origin;
    const submission = fetch(session.submitUrl, {
      body: formData({ log: { entries: [] } }),
      headers: { origin },
      method: "POST",
    }).catch(() => undefined);

    const signal = await started.promise;
    session.cancel();

    expect(signal.aborted).toBe(true);
    await expect(session.completed).rejects.toThrow("Login attempt was cancelled");
    await submission;
  });
});

/** Mirrors runLoginCommand: wait for the handoff verdict, then always stop the server. */
async function completeLikeLoginCommand(session: LoginHandoffSession): Promise<void> {
  try {
    await session.completed;
  } finally {
    await session.stop();
  }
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

async function expectServerStopped(session: LoginHandoffSession): Promise<void> {
  await expect(fetch(session.pageUrl)).rejects.toThrow();
}

function formData(value: unknown): FormData {
  const data = new FormData();
  data.set("har", new File([JSON.stringify(value)], "zepp.har", { type: "application/json" }));
  return data;
}

describe("guided setup", () => {
  function wizard(options: Parameters<typeof startLoginHandoffServer>[0]) {
    const session = startLoginHandoffServer(options);
    sessions.push(session);
    const origin = new URL(session.pageUrl).origin;
    function post(path: string, action: string, from = origin) {
      return fetch(new URL(path, origin), {
        method: "POST",
        headers: { origin: from, "x-setup-action": action },
        ...(action === "verify" ? { body: formData({ log: { entries: [{}] } }) } : {}),
      });
    }
    return { session, post };
  }
  test("local connection check rejects cross-origin requests, retries and gates sync", async () => {
    let checks = 0;
    let runs = 0;
    const { session, post } = wizard({
      onHar: async () => {
        throw new Error("unexpected file");
      },
      onCheck: async () => {
        if (++checks === 1) throw new Error("private diagnostic");
      },
      describeFailure: () => "missing",
      sync: async () => {
        runs++;
      },
    });
    expect((await fetch(`${session.submitUrl}?code=unverified`)).status).toBe(404);
    expect((await post(session.submitUrl, "check", "https://example.org")).status).toBe(403);
    expect(checks).toBe(0);
    const failure = await post(session.submitUrl, "check");
    expect(failure.status).toBe(422);
    const error = (await failure.json()) as { retry: string; failure: string };
    expect(error).toEqual({ failure: "missing", retry: expect.stringMatching(/^\/callback\//) });
    expect((await post(session.submitUrl, "check")).status).toBe(404);
    const ready = (await (await post(error.retry, "check")).json()) as { path: string };
    expect(ready).toMatchObject({ phase: "ready" });
    expect((await post(error.retry, "check")).status).toBe(409);
    expect(checks).toBe(2);
    expect(runs).toBe(0);
    expect((await post(ready.path, "finish")).status).toBe(200);
    await session.completed;
  });
  test("verified setup skips import, requires consent and restores progress on reload", async () => {
    let runs = 0;
    const { session, post } = wizard({
      resume: true,
      onHar: async () => {
        throw new Error("unexpected import");
      },
      sync: async () => {
        runs++;
      },
    });
    const page = async () => (await fetch(session.pageUrl)).text();
    const path = (await page()).match(/let path = "(\/setup\/[^"]+)"/)?.[1];
    if (!path) throw new Error("missing setup action");
    expect((await post(session.submitUrl, "verify")).status).toBe(404);
    expect((await post(path, "sync", "https://example.org")).status).toBe(403);
    expect((await post(path, "dashboard")).status).toBe(409);
    expect(runs).toBe(0);
    const next = (await (await post(path, "sync")).json()) as { path: string };
    expect(await page()).toContain(next.path);
    expect((await post(path, "sync")).status).toBe(404);
    expect((await post(next.path, "dashboard")).status).toBe(200);
    await session.completed;
    expect(runs).toBe(1);
  });
  test("requires verification, separates consent, counts saved batches and gates dashboard", async () => {
    const wait = Promise.withResolvers<void>();
    let opened = false;
    let runs = 0;
    const { session, post } = wizard({
      onHar: async () => {},
      sync: async (_, progress) => {
        runs++;
        progress(2);
        await wait.promise;
      },
      onFinish: (open) => {
        opened = open;
      },
    });
    const page = await fetch(session.pageUrl);
    const html = await page.text();
    const nonce = html.match(/<script nonce="([^"]+)"/)?.[1];
    expect(nonce).toBeTruthy();
    expect(page.headers.get("content-security-policy")).toContain(`'nonce-${nonce}'`);
    expect(html).not.toContain("CALLBACK_VALUE");
    expect((await post("/setup/unknown", "sync")).status).toBe(404);
    const ready = (await (await post(session.submitUrl, "verify")).json()) as { path: string };
    expect(runs).toBe(0);
    expect((await post(session.submitUrl, "verify")).status).toBe(409);
    expect((await post(ready.path, "dashboard")).status).toBe(409);
    expect((await post(ready.path, "sync", "https://example.org")).status).toBe(403);
    const running = (await (await post(ready.path, "sync")).json()) as { path: string };
    expect((await post(ready.path, "sync")).status).toBe(404);
    expect((await post(running.path, "sync")).status).toBe(409);
    expect(await (await post(running.path, "progress")).json()).toMatchObject({
      phase: "running",
      batches: 2,
    });
    wait.resolve();
    expect(await (await post(running.path, "progress")).json()).toMatchObject({
      phase: "synced",
      batches: 2,
    });
    expect((await post(running.path, "dashboard")).status).toBe(200);
    await session.completed;
    expect(opened).toBe(true);
    expect(runs).toBe(1);
  });

  test("retries use fresh actions, redact errors and support finishing without sync", async () => {
    let calls = 0;
    const { session, post } = wizard({
      onHar: async () => {
        if (!calls++) throw new Error("private response");
      },
      describeFailure: () => "account",
      sync: async () => {
        throw new Error("unexpected");
      },
    });
    const rejected = await post(session.submitUrl, "verify");
    expect(rejected.status).toBe(422);
    const body = (await rejected.json()) as { retry: string; failure: string };
    expect(body.failure).toBe("account");
    expect(JSON.stringify(body)).not.toContain("private response");
    expect((await post(session.submitUrl, "verify")).status).toBe(404);
    const ready = (await (await post(body.retry, "verify")).json()) as { path: string };
    expect((await post(ready.path, "finish")).status).toBe(200);
    await session.completed;
    expect(calls).toBe(2);
  });
  test("failed sync can be retried without another login and cancellation aborts the retry", async () => {
    let runs = 0;
    let aborted = false;
    const { session, post } = wizard({
      onHar: async () => {},
      sync: async (signal, progress) => {
        if (++runs === 1) {
          progress(1);
          throw new Error("private");
        }
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => {
            aborted = true;
            resolve();
          }),
        );
      },
    });
    const ready = (await (await post(session.submitUrl, "verify")).json()) as { path: string };
    const running = (await (await post(ready.path, "sync")).json()) as { path: string };
    expect(await (await post(running.path, "progress")).json()).toEqual({
      path: running.path,
      phase: "failed",
      batches: 1,
    });
    await post(running.path, "sync");
    session.cancel();
    await expect(session.completed).rejects.toThrow("cancelled");
    expect(aborted).toBe(true);
  });
});

test("guided imports retain the chosen range on reload and allow stopping a long sync", async () => {
  const requests: (string | undefined)[] = [];
  const session = startLoginHandoffServer({
    resume: true,
    onHar: async () => {
      throw new Error("unexpected file");
    },
    sync: async (signal, progress, from) => {
      requests.push(from);
      progress(2);
      await new Promise<void>((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error("cancelled"))),
      );
    },
  });
  sessions.push(session);
  const origin = new URL(session.pageUrl).origin;
  const html = await (await fetch(session.pageUrl)).text();
  const path = html.match(/let path = "(\/setup\/[^"]+)"/)?.[1];
  if (!path) throw new Error("Missing setup path");
  const post = (actionPath: string, action: string, history?: string) =>
    fetch(new URL(actionPath, origin), {
      method: "POST",
      headers: {
        origin,
        "x-setup-action": action,
        ...(history ? { "x-zepplens-history": history } : {}),
      },
    });
  expect((await post(path, "sync", "2025-02-29")).status).toBe(409);
  expect(requests).toHaveLength(0);
  const started = await post(path, "sync", "2024-01-01");
  expect(started.headers.get("x-setup-expires")).toBe("0");
  const result = (await started.json()) as { path: string };
  expect(result).toMatchObject({ from: "2024-01-01", batches: 2, phase: "running" });
  expect(await (await fetch(session.pageUrl)).text()).toContain(result.path);
  expect((await post(path, "cancel")).status).toBe(404);
  expect((await post(result.path, "cancel")).status).toBe(200);
  const stopped = await post(result.path, "progress");
  expect(Number(stopped.headers.get("x-setup-expires"))).toBeGreaterThan(Date.now());
  expect(await stopped.json()).toMatchObject({ phase: "cancelled", from: "2024-01-01" });
  expect(requests).toEqual(["2024-01-01"]);
  expect((await post(result.path, "finish")).status).toBe(200);
  await session.completed;
});
