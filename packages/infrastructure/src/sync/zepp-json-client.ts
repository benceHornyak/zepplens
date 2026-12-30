import { validateRegionOrigin } from "../auth";
import { awaitWithAbort } from "../network/await-with-abort";
import type { ZeppRequestPacer } from "./zepp-request-pacer";
import { ZeppSyncError } from "./zepp-sync-error";
import {
  defaultZeppPacer,
  sendZeppRequest,
  type ZeppFetch,
  zeppRequestHeaders,
} from "./zepp-transport";

export interface ZeppCredentials {
  accountId: string;
  regionOrigin: string;
  token: string;
}
export interface SourceOptions {
  now?: () => Date;
  fetch?: (request: Request) => Promise<Response>;
  /** Spaces requests; defaults to the shared pacer, or none when `fetch` is injected. */
  pacer?: ZeppRequestPacer;
}

export class ZeppJsonClient {
  readonly #fetch: ZeppFetch;
  readonly #origin: string;
  readonly #pacer: ZeppRequestPacer;
  constructor(
    private readonly credentials: ZeppCredentials,
    fetcher?: ZeppFetch,
    pacer?: ZeppRequestPacer,
  ) {
    this.#fetch = fetcher ?? fetch;
    this.#pacer = defaultZeppPacer(fetcher, pacer);
    this.#origin = validateRegionOrigin(credentials.regionOrigin);
    if (
      !/^\d{1,32}$/.test(credentials.accountId) ||
      !credentials.token ||
      /[\r\n]/.test(credentials.token)
    )
      throw new ZeppSyncError("Invalid stored credentials");
  }
  async get(
    path: string,
    params: Record<string, string>,
    parent?: AbortSignal,
  ): Promise<Record<string, unknown> | null> {
    const url = new URL(path, this.#origin);
    url.search = new URLSearchParams(params).toString();
    if (url.origin !== this.#origin) throw new ZeppSyncError("Invalid sync origin");
    const { response, signal } = await sendZeppRequest(
      url.toString(),
      zeppRequestHeaders(this.credentials.token),
      { fetch: this.#fetch, pacer: this.#pacer, signal: parent },
    );
    if (response.status === 404 || response.status === 410) return null;
    if (!response.ok)
      throw new ZeppSyncError(
        `Zepp extended sync request failed (HTTP ${response.status})`,
        response.status,
      );
    const max = 16 * 1024 * 1024;
    if (Number(response.headers.get("content-length")) > max) {
      void response.body?.cancel().catch(() => {});
      throw new ZeppSyncError("Zepp response too large", undefined, "response_too_large");
    }
    const reader = response.body?.getReader();
    if (!reader) throw new ZeppSyncError("Zepp response shape is invalid");
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const part = await awaitWithAbort(reader.read(), signal);
        if (part.done) break;
        total += part.value.length;
        if (total > max)
          throw new ZeppSyncError("Zepp response too large", undefined, "response_too_large");
        chunks.push(part.value);
      }
    } finally {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      bytes.set(c, offset);
      offset += c.length;
    }
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new ZeppSyncError("Zepp response JSON is invalid");
    }
    if (!record(payload)) throw new ZeppSyncError("Zepp response shape is invalid");
    if (payload.code !== undefined && payload.code !== 1 && payload.code !== 0)
      throw new ZeppSyncError("Zepp response reported an application error");
    return payload;
  }
}
export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function number(value: unknown): number | undefined {
  if (typeof value !== "number" && typeof value !== "string") return;
  if (value === "") return;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}
