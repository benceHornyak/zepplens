import { describe, expect, test } from "bun:test";
import { combineSyncSources } from "./combined-source";
import { ZeppBandDataSource } from "./zepp-band-data-source";
import { ZeppExtendedSource } from "./zepp-extended-source";
import { ZeppJsonClient } from "./zepp-json-client";
import { sharedZeppRequestPacer, ZeppRequestPacer } from "./zepp-request-pacer";
import { ZeppRetryLaterError } from "./zepp-sync-error";
import {
  defaultZeppPacer,
  retryAfterDelay,
  sendZeppRequest,
  zeppUserAgent,
} from "./zepp-transport";

const credentials = {
  accountId: "123456",
  regionOrigin: "https://api-mifit-de2.zepp.com",
  token: "test-token",
};
const url = "https://api-mifit-de2.zepp.com/test";

/** A fake clock whose sleep advances time at once; `hold` makes the next sleep wait for abort. */
function fakeClock(start = Date.parse("2026-12-13T10:00:00.000Z")) {
  let now = start;
  const sleeps: number[] = [];
  let hold = false;
  return {
    sleeps,
    advance: (ms: number) => {
      now += ms;
    },
    holdNextSleep: () => {
      hold = true;
    },
    now: () => now,
    sleep: (ms: number, signal?: AbortSignal) => {
      sleeps.push(ms);
      if (!hold) {
        now += ms;
        return Promise.resolve();
      }
      hold = false;
      return new Promise<void>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    },
  };
}

function pacerWith(clock: ReturnType<typeof fakeClock>, random = () => 0) {
  return new ZeppRequestPacer({ now: clock.now, random, sleep: clock.sleep });
}

describe("ZeppRequestPacer", () => {
  test("lets the first request through at once and spaces later ones by the interval", async () => {
    const clock = fakeClock();
    const pacer = pacerWith(clock);
    await pacer.wait();
    expect(clock.sleeps).toEqual([]);
    await pacer.wait();
    expect(clock.sleeps).toEqual([1_000]);
    clock.advance(300); // time the request itself took counts toward the gap
    await pacer.wait();
    expect(clock.sleeps).toEqual([1_000, 700]);
    clock.advance(5_000); // a slow response needs no extra wait
    await pacer.wait();
    expect(clock.sleeps).toEqual([1_000, 700]);
  });

  test("adds random jitter of at most 500 ms to each interval", async () => {
    const randoms = [0, 0.5, 0.999_999, 1];
    const clock = fakeClock();
    const pacer = pacerWith(clock, () => randoms.shift() ?? 0);
    for (let request = 0; request < 5; request++) await pacer.wait();
    expect(clock.sleeps).toEqual([1_000, 1_250, 1_500, 1_500]);
    for (const gap of clock.sleeps) {
      expect(gap).toBeGreaterThanOrEqual(1_000);
      expect(gap).toBeLessThanOrEqual(1_500);
    }
  });

  test("rejects a wait when the sync is cancelled and keeps serving later callers", async () => {
    const clock = fakeClock();
    const pacer = pacerWith(clock);
    await pacer.wait();
    clock.holdNextSleep();
    const controller = new AbortController();
    const waiting = pacer.wait(controller.signal);
    await Bun.sleep(0);
    expect(clock.sleeps).toEqual([1_000]);
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    await expect(pacer.wait(AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
    await pacer.wait();
  });

  test("holds later requests until a deferred time", async () => {
    const clock = fakeClock();
    const pacer = pacerWith(clock);
    await pacer.wait();
    pacer.deferUntil(clock.now() + 30_000);
    await pacer.wait();
    expect(clock.sleeps).toEqual([30_000]);
  });

  test("rejects invalid intervals and shares one pacer per process", () => {
    expect(() => new ZeppRequestPacer({ minIntervalMs: -1 })).toThrow(RangeError);
    expect(() => new ZeppRequestPacer({ maxJitterMs: 0.5 })).toThrow(RangeError);
    expect(sharedZeppRequestPacer()).toBe(sharedZeppRequestPacer());
    expect(defaultZeppPacer(undefined, undefined)).toBe(sharedZeppRequestPacer());
    expect(defaultZeppPacer(fetch, undefined)).not.toBe(sharedZeppRequestPacer());
  });
});

describe("sendZeppRequest backoff", () => {
  const send = (
    responses: (() => Response)[],
    clock = fakeClock(),
    signal?: AbortSignal,
  ): { calls: Request[]; clock: typeof clock; result: ReturnType<typeof sendZeppRequest> } => {
    const calls: Request[] = [];
    const result = sendZeppRequest(
      url,
      {},
      {
        fetch: async (request) => {
          calls.push(request);
          return (responses.shift() ?? (() => Response.json({})))();
        },
        pacer: pacerWith(clock),
        signal,
      },
    );
    return { calls, clock, result };
  };
  const limited =
    (retryAfter?: string, status = 429) =>
    () =>
      new Response("slow down", {
        status,
        ...(retryAfter === undefined ? {} : { headers: { "retry-after": retryAfter } }),
      });

  test("waits a Retry-After given in seconds and retries the same request", async () => {
    const { calls, clock, result } = send([limited("30")]);
    expect((await result).response.status).toBe(200);
    expect(calls.map(({ url }) => url)).toEqual([url, url]);
    expect(clock.sleeps).toEqual([30_000]);
  });

  test("waits a Retry-After given as an HTTP-date", async () => {
    const { calls, clock, result } = send([limited("Sun, 13 Dec 2026 10:00:45 GMT")]);
    expect((await result).response.status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(clock.sleeps).toEqual([45_000]);
  });

  test("retries a 503 that carries Retry-After but returns a plain 503 to the caller", async () => {
    const retried = send([limited("2", 503)]);
    expect((await retried.result).response.status).toBe(200);
    expect(retried.calls).toHaveLength(2);
    const plain = send([() => new Response(null, { status: 503 })]);
    expect((await plain.result).response.status).toBe(503);
    expect(plain.calls).toHaveLength(1);
  });

  test("gives up after two retries and says when to try again", async () => {
    const { calls, result } = send([limited("5"), limited("5"), limited("5"), limited("5")]);
    const error = await result.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ZeppRetryLaterError);
    expect(calls).toHaveLength(3);
    expect((error as ZeppRetryLaterError).status).toBe(429);
    expect((error as ZeppRetryLaterError).retryAt?.toISOString()).toBe("2026-12-13T10:00:15.000Z");
    expect((error as Error).message).toContain("try again after 2026-12-13 10:01 UTC");
  });

  test("stops at once when Zepp asks for more than a minute", async () => {
    const { calls, clock, result } = send([limited("3600")]);
    const error = await result.catch((caught: unknown) => caught);
    expect(calls).toHaveLength(1);
    expect(clock.sleeps).toEqual([]);
    expect(error).toBeInstanceOf(ZeppRetryLaterError);
    expect((error as Error).message).toBe(
      "Zepp is rate limiting ZeppLens requests (HTTP 429); try again after 2026-12-13 11:00 UTC (in about 60 minutes)",
    );
    const untimed = await send([limited()]).result.catch((caught: unknown) => caught);
    expect((untimed as Error).message).toContain("wait a few minutes");
    expect((untimed as ZeppRetryLaterError).retryAt).toBeUndefined();
  });

  test("never retries rejected authentication", async () => {
    for (const status of [401, 403]) {
      const { calls, result } = send([limited("1", status)]);
      expect((await result).response.status).toBe(status);
      expect(calls).toHaveLength(1);
    }
  });

  test("cancelling during a Retry-After wait stops the request", async () => {
    const clock = fakeClock();
    clock.holdNextSleep();
    const controller = new AbortController();
    const { calls, result } = send([limited("30")], clock, controller.signal);
    await Bun.sleep(0);
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toHaveLength(1);
  });

  test("parses Retry-After values strictly", () => {
    const now = Date.parse("2026-12-13T10:00:00.000Z");
    expect(retryAfterDelay("12", now)).toBe(12_000);
    expect(retryAfterDelay(" 0 ", now)).toBe(0);
    expect(retryAfterDelay("Sun, 13 Dec 2026 09:00:00 GMT", now)).toBe(0);
    for (const value of [null, "", "-5", "1.5", "soon"]) {
      expect(retryAfterDelay(value, now)).toBeUndefined();
    }
  });
});

describe("Zepp request identity and pacing in sources", () => {
  const bandResponse = (request: Request) => {
    const date = new URL(request.url).searchParams.get("from_date");
    return Response.json({ data: [{ date_time: date, summary: '{"tz":0}' }] });
  };
  const extendedResponse = (request: Request) =>
    Response.json(
      new URL(request.url).pathname.endsWith("history.json")
        ? { code: 1, data: { summary: [], next: -1 } }
        : { items: [] },
    );

  test("every client sends the same honest user agent and keeps the app headers", async () => {
    const requests: Request[] = [];
    const record = (respond: (request: Request) => Response) => async (request: Request) => {
      requests.push(request);
      return respond(request);
    };
    const now = () => new Date("2026-12-13T12:00:00.000Z");
    const band = new ZeppBandDataSource(credentials, {
      fetch: record(bandResponse),
      now,
      timeZone: "UTC",
    });
    const extended = new ZeppExtendedSource(credentials, { fetch: record(extendedResponse), now });
    for await (const _ of combineSyncSources(band, extended).fetch({ cursors: [] })) {
      // consume
    }
    await new ZeppJsonClient(credentials, record(extendedResponse)).get("/v2/users/me/events", {});
    const paths = new Set(requests.map(({ url }) => new URL(url).pathname));
    expect(paths.size).toBeGreaterThanOrEqual(5);
    expect(zeppUserAgent).toMatch(/^zepplens\/\d+\.\d+\.\d+/);
    for (const request of requests) {
      expect(request.headers.get("user-agent")).toBe(zeppUserAgent);
      expect(request.headers.get("appname")).toBe("com.huami.midong");
      expect(request.headers.get("appplatform")).toBe("ios_phone");
    }
  });

  test("one pacer spaces every request across combined sources", async () => {
    const clock = fakeClock();
    const pacer = pacerWith(clock);
    let calls = 0;
    const counted = (respond: (request: Request) => Response) => async (request: Request) => {
      calls++;
      return respond(request);
    };
    const now = () => new Date(clock.now());
    const band = new ZeppBandDataSource(credentials, {
      backfillFrom: "2026-12-04",
      fetch: counted(bandResponse),
      now,
      pacer,
      timeZone: "UTC",
    });
    const extended = new ZeppExtendedSource(credentials, {
      backfillFrom: "2026-12-04",
      fetch: counted(extendedResponse),
      now,
      pacer,
    });
    for await (const _ of combineSyncSources(extended, band).fetch({ cursors: [] })) {
      // consume
    }
    expect(calls).toBe(16); // 5 metric streams + 1 workout page + 10 days
    expect(clock.sleeps).toEqual(Array(calls - 1).fill(1_000));
  });

  test("cancelling a backfill while it waits between requests stops it", async () => {
    const clock = fakeClock();
    let calls = 0;
    const source = new ZeppBandDataSource(credentials, {
      backfillFrom: "2026-01-01",
      fetch: async (request) => {
        calls++;
        clock.holdNextSleep();
        return bandResponse(request);
      },
      now: () => new Date("2026-12-13T12:00:00.000Z"),
      pacer: pacerWith(clock),
      timeZone: "UTC",
    });
    const controller = new AbortController();
    const batches: unknown[] = [];
    const run = (async () => {
      for await (const batch of source.fetch({ cursors: [], signal: controller.signal })) {
        batches.push(batch);
      }
    })();
    await Bun.sleep(0);
    controller.abort();
    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toBe(1);
    expect(batches).toHaveLength(1);
  });
});
