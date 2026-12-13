import { awaitWithAbort } from "../network/await-with-abort";

export interface ZeppRequestPacerOptions {
  /** Shortest gap between the starts of two requests. Default 1000 ms. */
  minIntervalMs?: number;
  /** Largest random extra gap added to each interval. Default 500 ms. */
  maxJitterMs?: number;
  now?: () => number;
  /** Must settle by rejecting when `signal` aborts. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Returns a number in [0, 1). */
  random?: () => number;
}

/**
 * Spaces requests to Zepp's undocumented API so a sync, however long, sends at most about one
 * request per second. The first request goes out at once; each later one waits until
 * `minIntervalMs` plus a random `0..maxJitterMs` has passed since the previous one started.
 * Callers are served one at a time, in order.
 */
export class ZeppRequestPacer {
  readonly #maxJitterMs: number;
  readonly #minIntervalMs: number;
  readonly #now: () => number;
  readonly #random: () => number;
  readonly #sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  #nextAt = Number.NEGATIVE_INFINITY;
  #turn: Promise<void> = Promise.resolve();

  constructor(options: ZeppRequestPacerOptions = {}) {
    this.#minIntervalMs = options.minIntervalMs ?? 1_000;
    this.#maxJitterMs = options.maxJitterMs ?? 500;
    for (const value of [this.#minIntervalMs, this.#maxJitterMs]) {
      if (!Number.isSafeInteger(value) || value < 0)
        throw new RangeError("Invalid pacing interval");
    }
    this.#now = options.now ?? Date.now;
    this.#random = options.random ?? Math.random;
    this.#sleep = options.sleep ?? sleep;
  }

  now(): number {
    return this.#now();
  }

  /** Resolves when the next request may start, or rejects once `signal` aborts. */
  wait(signal?: AbortSignal): Promise<void> {
    const turn = this.#turn.then(() => this.#take(signal));
    this.#turn = turn.catch(() => {});
    return signal ? awaitWithAbort(turn, signal) : turn;
  }

  /** Holds every later request until `time` (epoch ms), as a `Retry-After` asks. */
  deferUntil(time: number): void {
    this.#nextAt = Math.max(this.#nextAt, time);
  }

  async #take(signal: AbortSignal | undefined): Promise<void> {
    signal?.throwIfAborted();
    for (let delay = this.#nextAt - this.#now(); delay > 0; delay = this.#nextAt - this.#now()) {
      await this.#sleep(delay, signal);
    }
    signal?.throwIfAborted();
    const jitter = Math.floor(this.#random() * (this.#maxJitterMs + 1));
    this.#nextAt = this.#now() + this.#minIntervalMs + Math.min(jitter, this.#maxJitterMs);
  }
}

let shared: ZeppRequestPacer | undefined;

/** The process-wide pacer every Zepp data source uses unless given its own. */
export function sharedZeppRequestPacer(): ZeppRequestPacer {
  shared ??= new ZeppRequestPacer();
  return shared;
}

/** No pacing: for callers that inject their own transport, such as tests. */
export function unpacedZeppRequests(): ZeppRequestPacer {
  return new ZeppRequestPacer({ maxJitterMs: 0, minIntervalMs: 0 });
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const aborted = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", aborted);
      resolve();
    }, ms);
    signal?.addEventListener("abort", aborted, { once: true });
  });
}
