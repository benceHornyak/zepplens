import { zepplensVersion } from "@zepplens/contracts";
import { awaitWithAbort } from "../network/await-with-abort";
import {
  sharedZeppRequestPacer,
  unpacedZeppRequests,
  type ZeppRequestPacer,
} from "./zepp-request-pacer";
import { ZeppRetryLaterError } from "./zepp-sync-error";

export const zeppUserAgent = `zepplens/${zepplensVersion}`;
/** Longest `Retry-After` a sync waits out by itself before giving up. */
export const maxRetryAfterMs = 60_000;
/** How many times one request is repeated after Zepp asked ZeppLens to wait. */
export const maxRetriesAfterBackoff = 2;
const requestTimeoutMs = 35_000;

export type ZeppFetch = (request: Request) => Promise<Response>;

/** Every Zepp data request carries the same headers, including an honest user agent. */
export function zeppRequestHeaders(token: string): Record<string, string> {
  return {
    accept: "application/json",
    // The Zepp app's identifiers; the API is not verified to answer without them.
    appname: "com.huami.midong",
    appplatform: "ios_phone",
    apptoken: token,
    "user-agent": zeppUserAgent,
  };
}

/** A caller that injects its own transport (a test double) is not paced unless it asks. */
export function defaultZeppPacer(
  fetch: ZeppFetch | undefined,
  pacer: ZeppRequestPacer | undefined,
): ZeppRequestPacer {
  return pacer ?? (fetch ? unpacedZeppRequests() : sharedZeppRequestPacer());
}

/**
 * Sends one paced GET to Zepp. A 429, or a 503 with `Retry-After`, is retried up to
 * `maxRetriesAfterBackoff` times when Zepp asks for at most `maxRetryAfterMs`; otherwise it
 * fails with a `ZeppRetryLaterError` saying when to try again. Every other response, 401 and
 * 403 included, is returned untouched. The returned signal also bounds reading the body.
 */
export async function sendZeppRequest(
  url: string,
  headers: Record<string, string>,
  options: { fetch: ZeppFetch; pacer: ZeppRequestPacer; signal?: AbortSignal | undefined },
): Promise<{ response: Response; signal: AbortSignal }> {
  const { pacer } = options;
  for (let attempt = 0; ; attempt++) {
    await pacer.wait(options.signal);
    const timeout = AbortSignal.timeout(requestTimeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    const response = await awaitWithAbort(
      options.fetch(new Request(url, { headers, redirect: "manual", signal })),
      signal,
    );
    const retryAfter = response.headers.get("retry-after");
    if (response.status !== 429 && !(response.status === 503 && retryAfter !== null)) {
      return { response, signal };
    }
    void response.body?.cancel().catch(() => {});
    const now = pacer.now();
    const delay = retryAfterDelay(retryAfter, now);
    if (delay !== undefined && delay <= maxRetryAfterMs && attempt < maxRetriesAfterBackoff) {
      pacer.deferUntil(now + delay);
      continue;
    }
    throw retryLaterError(response.status, delay, now);
  }
}

/** Milliseconds a `Retry-After` value (delta-seconds or HTTP-date) asks for, if it is valid. */
export function retryAfterDelay(value: string | null, now: number): number | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isSafeInteger(seconds) ? seconds * 1_000 : undefined;
  }
  // Every HTTP-date form starts with a day name; this keeps Date.parse from guessing at numbers.
  if (!/^[A-Za-z]{3,9},? /.test(trimmed)) return undefined;
  const at = Date.parse(trimmed);
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined;
}

function retryLaterError(status: number, delay: number | undefined, now: number) {
  const problem =
    status === 429
      ? "Zepp is rate limiting ZeppLens requests (HTTP 429)"
      : "Zepp sync service is unavailable (HTTP 503)";
  const retryAt = delay === undefined ? undefined : new Date(now + delay);
  if (!retryAt || !Number.isFinite(retryAt.getTime())) {
    return new ZeppRetryLaterError(
      `${problem}; wait a few minutes before syncing again`,
      status,
      undefined,
    );
  }
  const iso = new Date(Math.ceil(retryAt.getTime() / 60_000) * 60_000).toISOString();
  return new ZeppRetryLaterError(
    `${problem}; try again after ${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC (in about ${duration(delay ?? 0)})`,
    status,
    retryAt,
  );
}

function duration(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  if (minutes < 120) return minutes === 1 ? "1 minute" : `${minutes} minutes`;
  return `${Math.ceil(minutes / 60)} hours`;
}
