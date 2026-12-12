import { LoginAttemptError, LoginAttemptRegistry } from "@zepplens/application";
import csvScript from "@zepplens/contracts/sport-csv" with { type: "text" };
import styles from "./onboarding.css" with { type: "text" };
import onboarding from "./onboarding.html" with { type: "text" };
import script from "./onboarding.js" with { type: "text" };
import { type SetupSync, setupActions } from "./setup-actions";

declare const SETUP_FONTS: string;
export interface LoginHandoffSession {
  cancel(): void;
  completed: Promise<void>;
  pageUrl: string;
  /**
   * Shuts the server down. Once an upload has reached a verdict, the in-flight
   * response is drained first (bounded) so the browser sees the result page;
   * otherwise the server is force-closed immediately.
   */
  stop(): Promise<void>;
  submitUrl: string;
}

interface LoginHandoffOptions {
  resume?: boolean;
  createState?: () => string;
  drainTimeoutMs?: number;
  maxBytes?: number;
  now?: () => number;
  onHar(value: unknown, signal: AbortSignal): Promise<void>;
  onCheck?(signal: AbortSignal): Promise<void>;
  timeoutMs?: number;
  sync?: SetupSync;
  onFinish?: (open: boolean) => void;
  describeFailure?: (
    error: unknown,
  ) =>
    | "account"
    | "missing"
    | "conflicting_credentials"
    | "credential_not_found"
    | "rejected"
    | "offline"
    | "unknown";
}

const defaultMaxBytes = 32 * 1_024 * 1_024;
const multipartOverheadAllowance = 64 * 1_024;
const defaultDrainTimeoutMs = 2_000;

export function startLoginHandoffServer(options: LoginHandoffOptions): LoginHandoffSession {
  const now = options.now ?? Date.now;
  const attempts = new LoginAttemptRegistry({
    createState: options.createState ?? createLoginState,
    now,
  });
  const timeoutMs = options.timeoutMs ?? 15 * 60_000;
  const attempt = attempts.begin(timeoutMs);
  let expiresAt = attempt.expiresAt;
  const encodedState = encodeURIComponent(attempt.state);
  let current = attempt;
  const maxBytes = options.maxBytes ?? defaultMaxBytes;
  const drainTimeoutMs = options.drainTimeoutMs ?? defaultDrainTimeoutMs;
  const completion = Promise.withResolvers<void>();
  completion.promise.catch(() => undefined);
  const handlerCancellation = new AbortController();
  let settled = false;
  let answered = false;
  let drained: Promise<void> | undefined;
  let host = "";
  let origin = "";
  let timeout: ReturnType<typeof setTimeout> | undefined;

  const settle = (result: "resolve" | "reject", error?: Error) => {
    if (settled) return;
    settled = true;
    if (timeout) clearTimeout(timeout);
    if (result === "resolve") completion.resolve();
    else completion.reject(error ?? new Error("Login handoff failed"));
  };

  const actions =
    options.sync &&
    setupActions(options.sync, handlerCancellation.signal, (open) => {
      options.onFinish?.(open);
      answered = true;
      settle("resolve");
    });
  if (options.resume) actions?.start();
  const json = (data: unknown, status = 200) =>
    Response.json(data, { status, headers: responseHeaders("application/json") });
  const server = serveOnRandomLoopback(async (request) => {
    if (request.headers.get("host") !== host) {
      return textResponse("Request host was rejected", 400);
    }
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === `/login/${encodedState}`) {
      const nonce = crypto.randomUUID();
      const page = String(onboarding)
        .replace("/*SETUP_CSS*/", () => String(styles))
        .replace("/*SETUP_JS*/", () => `${csvScript}\n${script}`)
        .replace("/*FONT_VALUE*/", typeof SETUP_FONTS === "string" ? SETUP_FONTS : "")
        .replaceAll("NONCE_VALUE", nonce)
        .replace("EXPIRES_VALUE", String(expiresAt))
        .replace("LIMIT_VALUE", String(maxBytes))
        .replace(
          "/callback/CALLBACK_VALUE",
          actions?.snapshot().path || `/callback/${encodeURIComponent(current.state)}`,
        );
      const headers = responseHeaders("text/html; charset=utf-8");
      headers["content-security-policy"] +=
        `; script-src 'nonce-${nonce}'; connect-src 'self'; font-src data:`;
      return new Response(page, { headers });
    }
    const action = actions?.matches(url.pathname);
    if (
      request.method !== "POST" ||
      (!action &&
        (options.resume || url.pathname !== `/callback/${encodeURIComponent(current.state)}`))
    ) {
      return textResponse("Not found", 404);
    }
    if (!isSameOriginSubmission(request.headers, origin, `${origin}/login/${encodedState}`)) {
      return textResponse("Request origin was rejected", 403);
    }

    if (action && actions) {
      const actionName = request.headers.get("x-setup-action");
      const outcome = actions.act(actionName, request.headers.get("x-zepplens-history"));
      if (!outcome) return textResponse("Invalid setup action", 409);
      if (actionName === "sync") {
        // Only a verified, user-initiated import may outlast the login deadline.
        // Leave the credential challenge expired, and give the result its own idle timer.
        clearTimeout(timeout);
        expiresAt = 0;
        void actions.drain()?.then(() => {
          if (settled) return;
          expiresAt = now() + timeoutMs;
          armTimeout();
        });
      }
      const result = json(outcome);
      result.headers.set("x-setup-expires", String(expiresAt));
      return result;
    }
    const operation = request.headers.get("x-setup-action");
    const check = operation === "check" ? options.onCheck : undefined;
    if (operation === "check" && !check) return textResponse("Check unavailable", 409);
    const wizard = operation === "verify" || !!check;
    const submitted = current;
    const contentLength = Number(request.headers.get("content-length") ?? "0");
    if (!Number.isFinite(contentLength) || contentLength > maxBytes + multipartOverheadAllowance) {
      return textResponse("HAR file is too large", 413);
    }

    let value: unknown;
    if (!check) {
      try {
        const data = await request.formData();
        const file = data.get("har");
        if (!(file instanceof File)) return textResponse("HAR file is required", 400);
        if (file.size > maxBytes) return textResponse("HAR file is too large", 413);
        value = JSON.parse(await file.text()) as unknown;
      } catch {
        return textResponse("HAR file is not valid JSON", 400);
      }
    }

    try {
      attempts.consume(submitted.state);
    } catch (error) {
      if (error instanceof LoginAttemptError && error.code === "replayed") {
        return textResponse("Login handoff was already used", 409);
      }
      if (error instanceof LoginAttemptError && error.code === "expired") {
        return textResponse("Login handoff expired", 410);
      }
      return textResponse("Login handoff was rejected", 403);
    }

    try {
      if (check) await check(handlerCancellation.signal);
      else await options.onHar(value, handlerCancellation.signal);
      if (wizard && actions) return json(actions.start());
      answered = true;
      settle("resolve");
      if (wizard) return json({ phase: "finished" });
      return htmlResponse(successPage());
    } catch (error) {
      const remaining = attempt.expiresAt - now();
      if (wizard && !settled && remaining >= 1000) {
        current = attempts.begin(remaining);
        return json(
          {
            failure: options.describeFailure?.(error) ?? "unknown",
            retry: `/callback/${encodeURIComponent(current.state)}`,
          },
          422,
        );
      }
      answered = true;
      settle("reject", error instanceof Error ? error : new Error("Login handoff failed"));
      return textResponse("Zepp credential verification failed", 422);
    }
  }, maxBytes + multipartOverheadAllowance);

  host = `127.0.0.1:${server.port}`;
  origin = `http://${host}`;
  function armTimeout() {
    timeout = setTimeout(
      () => {
        attempts.cancel(current.state);
        handlerCancellation.abort();
        settle("reject", new LoginAttemptError("expired", "Login attempt expired"));
        server.stop(true);
      },
      Math.max(0, expiresAt - now()),
    );
    timeout.unref?.();
  }
  armTimeout();

  const forceStopped = Promise.withResolvers<void>();
  const forceStop = async () => {
    attempts.cancel(current.state);
    handlerCancellation.abort();
    settle("reject", new LoginAttemptError("cancelled", "Login attempt was cancelled"));
    try {
      await server.stop(true);
    } finally {
      forceStopped.resolve();
    }
  };

  // The verdict settles `completed` before the handler returns its response, so
  // a force-close here would drop the result page. A graceful stop stops
  // listening, closes idle connections and waits for in-flight responses; the
  // deadline keeps a stalled extra request from holding the CLI open, and a
  // cancel (Ctrl+C) ends the drain at once. Every outcome clears the deadline
  // so a finished drain never keeps the process alive.
  const drain = () => {
    drained ??= new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(deadline);
        resolve();
      };
      const deadline = setTimeout(
        () => void server.stop(true).then(finish, finish),
        drainTimeoutMs,
      );
      server.stop(false).then(finish, finish);
      void forceStopped.promise.then(finish);
    });
    return drained;
  };

  return {
    cancel: () => void forceStop(),
    completed: completion.promise,
    pageUrl: `${origin}/login/${encodedState}`,
    stop: async () => {
      await (answered ? drain() : forceStop());
      await actions?.drain();
    },
    submitUrl: `${origin}/callback/${encodedState}`,
  };
}

function serveOnRandomLoopback(
  fetchHandler: (request: Request) => Response | Promise<Response>,
  maxRequestBodySize: number,
) {
  let lastError: unknown;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      return Bun.serve({
        fetch: fetchHandler,
        hostname: "127.0.0.1",
        maxRequestBodySize,
        port: randomHighPort(),
      });
    } catch (error) {
      lastError = error;
      if (!isAddressInUse(error)) throw error;
    }
  }
  throw lastError ?? new Error("No loopback port was available");
}

function randomHighPort(): number {
  const value = crypto.getRandomValues(new Uint16Array(1))[0] ?? 0;
  return 49_152 + (value % 16_384);
}

function isAddressInUse(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && "code" in error && error.code === "EADDRINUSE"
  );
}

function createLoginState(): string {
  return `${crypto.randomUUID().replaceAll("-", "")}${crypto.randomUUID().replaceAll("-", "")}`;
}

function responseHeaders(contentType: string): Record<string, string> {
  return {
    "cache-control": "no-store",
    "content-security-policy":
      "default-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; style-src 'unsafe-inline'",
    "content-type": contentType,
    "referrer-policy": "same-origin",
    "x-content-type-options": "nosniff",
  };
}

function isSameOriginSubmission(
  headers: Headers,
  expectedOrigin: string,
  expectedReferer: string,
): boolean {
  const requestOrigin = headers.get("origin");
  if (requestOrigin && requestOrigin !== "null") return requestOrigin === expectedOrigin;
  return (
    headers.get("sec-fetch-site") === "same-origin" && headers.get("referer") === expectedReferer
  );
}

function htmlResponse(body: string): Response {
  return new Response(body, {
    headers: responseHeaders("text/html; charset=utf-8"),
  });
}

function textResponse(body: string, status: number): Response {
  return new Response(body, {
    headers: responseHeaders("text/plain; charset=utf-8"),
    status,
  });
}

function successPage(): string {
  return '<!doctype html><html lang="en"><meta charset="utf-8"><title>ZeppLens connected</title><body><main><h1>ZeppLens connected</h1><p>You can close this tab and delete the HAR file.</p></main></body></html>';
}
