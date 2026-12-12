import { validateRegionOrigin } from "../auth";
import { awaitWithAbort } from "../network/await-with-abort";
import { ZeppSyncError } from "./zepp-band-data-source";

export interface ZeppCredentials {
  accountId: string;
  regionOrigin: string;
  token: string;
}
export interface SourceOptions {
  now?: () => Date;
  fetch?: (request: Request) => Promise<Response>;
}

export class ZeppJsonClient {
  readonly #origin: string;
  constructor(
    private readonly credentials: ZeppCredentials,
    private readonly fetcher: (request: Request) => Promise<Response> = fetch,
  ) {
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
    const signal = parent
      ? AbortSignal.any([parent, AbortSignal.timeout(35000)])
      : AbortSignal.timeout(35000);
    const response = await awaitWithAbort(
      this.fetcher(
        new Request(url.toString(), {
          headers: {
            accept: "application/json",
            apptoken: this.credentials.token,
            appname: "com.huami.midong",
            appplatform: "ios_phone",
          },
          redirect: "manual",
          signal,
        }),
      ),
      signal,
    );
    if (response.status === 404 || response.status === 410) return null;
    if (!response.ok)
      throw new ZeppSyncError(
        `Zepp extended sync request failed (HTTP ${response.status})`,
        response.status,
      );
    const max = 16 * 1024 * 1024;
    if (Number(response.headers.get("content-length")) > max)
      throw new ZeppSyncError("Zepp response too large");
    const reader = response.body?.getReader();
    if (!reader) throw new ZeppSyncError("Zepp response shape is invalid");
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const part = await awaitWithAbort(reader.read(), signal);
        if (part.done) break;
        total += part.value.length;
        if (total > max) throw new ZeppSyncError("Zepp response too large");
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
