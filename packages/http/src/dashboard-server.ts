import type { HealthCoverageReadModel, HealthReadModel } from "@zepplens/application";
import {
  ContractValidationError,
  healthApiVersion,
  type MetricObservationContract,
  type MetricSeriesQueryContract,
  type NetworkExposureContract,
  parseCoverageQuery,
  parseMetricSeriesQuery,
  parseWorkoutQuery,
  syncRequestSchema,
  UnknownMetricError,
} from "@zepplens/contracts";

import { ollamaResponse } from "./ollama";
import { type ArchiveSync, createSyncJob, historyStart } from "./sync-job";

interface DashboardServerOptions {
  sync?: ArchiveSync;
  allowedHosts?: readonly string[];
  fallbackToFreePort?: boolean;
  apiToken?: string;
  hostname?: "0.0.0.0" | "127.0.0.1";
  html: string;
  port?: number;
  query: HealthReadModel & HealthCoverageReadModel;
}

export interface DashboardServer {
  stop(): void | Promise<void>;
  url: URL;
  urls: readonly URL[];
}

export class DashboardServerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DashboardServerError";
  }
}

export function startDashboardServer(options: DashboardServerOptions): DashboardServer {
  const port = options.port ?? 43_921;
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error("Dashboard port is invalid");
  }
  if (options.apiToken !== undefined && options.apiToken.length < 32) {
    throw new Error("Dashboard API token is too short");
  }
  const hostname = options.hostname ?? "127.0.0.1";
  const network: NetworkExposureContract = {
    exposure: hostname === "127.0.0.1" ? "loopback" : "lan",
  };
  const hosts = hostname === "127.0.0.1" ? ["127.0.0.1"] : [...(options.allowedHosts ?? [])];
  if (hosts.length === 0 || hosts.some((host) => !isIpv4Address(host))) {
    throw new Error("Dashboard allowed hosts are invalid");
  }
  const authorities = new Set<string>();
  const shutdown = new AbortController();
  const job =
    hostname === "127.0.0.1" && options.sync
      ? createSyncJob(options.sync, shutdown.signal)
      : undefined;
  const bind = (listenPort: number) =>
    Bun.serve({
      async fetch(request) {
        try {
          const authority = request.headers.get("host");
          if (!authority || !authorities.has(authority)) return forbidden();
          const requestOrigin = request.headers.get("origin");
          if (requestOrigin && requestOrigin !== `http://${authority}`) return forbidden();
          const url = new URL(request.url);
          const syncJob = url.pathname === "/api/v1/sync" ? job : undefined;
          if (
            request.method === "POST" &&
            hostname === "127.0.0.1" &&
            (syncJob || url.pathname === "/api/v1/ollama")
          ) {
            if (requestOrigin !== `http://${authority}`) return forbidden();
            if (!isAuthorized(request, options.apiToken)) return unauthorized();
            if (
              url.search ||
              request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
                "application/json"
            )
              return json({ error: "invalid_request" }, 400);
            if (!syncJob) return await ollamaResponse(request);
            const parsed = syncRequestSchema.safeParse(await request.json().catch(() => null));
            if (!parsed.success) return json({ error: "invalid_request" }, 400);
            if (parsed.data.action === "cancel") {
              const accepted = syncJob.cancel(parsed.data.id);
              return json(syncJob.snapshot(), accepted ? 202 : 409);
            }
            const from = historyStart(parsed.data.history ?? null);
            if (from === false) return json({ error: "invalid_date" }, 400);
            const started = syncJob.start(from);
            return json(syncJob.snapshot(), started ? 202 : 409);
          }
          if (request.method !== "GET" && request.method !== "HEAD") {
            return new Response("Method Not Allowed", {
              headers: { ...plainHeaders, allow: "GET, HEAD" },
              status: 405,
            });
          }
          if (url.pathname.startsWith("/api/")) {
            if (!isAuthorized(request, options.apiToken)) return unauthorized();
            if (syncJob && !url.search) return json(syncJob.snapshot());
            return apiResponse(url, options.query, network);
          }
          if (url.pathname.includes(".")) {
            return new Response("Not Found", { headers: plainHeaders, status: 404 });
          }
          // A fresh nonce per document: a nonce reused across responses stops being a secret.
          const nonce = crypto.randomUUID().replaceAll("-", "");
          return new Response(options.html.replace("<script ", `<script nonce="${nonce}" `), {
            headers: {
              "cache-control": "no-cache",
              "content-security-policy": `default-src 'self'; img-src 'self' data:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'`,
              "content-type": "text/html; charset=utf-8",
              "x-content-type-options": "nosniff",
            },
          });
        } catch {
          return new Response("Internal Server Error", { headers: plainHeaders, status: 500 });
        }
      },
      hostname,
      maxRequestBodySize: hostname === "127.0.0.1" ? 64 * 1024 : 1024,
      port: listenPort,
    });
  let server: ReturnType<typeof bind>;
  try {
    server = bind(port);
  } catch (error) {
    if (
      hostname !== "127.0.0.1" ||
      !options.fallbackToFreePort ||
      !(error instanceof Error && "code" in error && error.code === "EADDRINUSE")
    ) {
      throw new DashboardServerError(`Port ${port} is unavailable on ${hostname}`);
    }
    try {
      server = bind(0);
    } catch {
      throw new DashboardServerError("No loopback port available for the dashboard");
    }
  }
  const urls = hosts.map((host) => new URL(`http://${host}:${server.port}/`));
  for (const host of hosts) authorities.add(`${host}:${server.port}`);
  return {
    async stop() {
      shutdown.abort();
      await server.stop(true);
      await job?.drain();
    },
    url: urls[0] ?? new URL(`http://127.0.0.1:${server.port}/`),
    urls,
  };
}

function isIpv4Address(value: string): boolean {
  const octets = value.split(".");
  return (
    octets.length === 4 &&
    octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) >= 0 && Number(octet) <= 255)
  );
}

function apiResponse(
  url: URL,
  query: HealthReadModel & HealthCoverageReadModel,
  network: NetworkExposureContract,
): Response {
  if (url.pathname === "/api/v1/workouts") {
    let parsed: ReturnType<typeof parseWorkoutQuery>;
    try {
      parsed = parseWorkoutQuery(url.searchParams);
    } catch {
      return json({ error: "invalid_workout_query" }, 400);
    }
    return json(query.workouts(parsed));
  }
  if (url.pathname.startsWith("/api/v1/workouts/")) {
    const id = url.pathname.slice("/api/v1/workouts/".length);
    if (!/^[a-f0-9]{64}$/.test(id)) return json({ error: "invalid_workout_id" }, 400);
    if (url.searchParams.size > 0) return json({ error: "invalid_workout_query" }, 400);
    const workout = query.workout(id);
    return workout ? json(workout) : json({ error: "not_found" }, 404);
  }
  if (url.pathname === "/api/v1/status") {
    if (url.searchParams.size > 0) return json({ error: "invalid_status_query" }, 400);
    return json({ ...query.status(), network, workoutBounds: query.workoutBounds?.() });
  }
  if (url.pathname === "/api/v1/coverage") {
    let parsed: ReturnType<typeof parseCoverageQuery>;
    try {
      parsed = parseCoverageQuery(url.searchParams);
    } catch (error) {
      if (error instanceof UnknownMetricError) return json({ error: "unknown_metric" }, 404);
      return json({ error: "invalid_coverage_query" }, 400);
    }
    // One row past the limit tells "the whole range" from "the first `limit` rows".
    const intervals = query.coverage({ ...parsed, limit: parsed.limit + 1 });
    return json({
      intervals: intervals.slice(0, parsed.limit),
      truncated: intervals.length > parsed.limit,
    });
  }
  const prefix = "/api/v1/metrics/";
  if (url.pathname.startsWith(prefix)) {
    let parsed: MetricSeriesQueryContract;
    try {
      // decodeURIComponent throws URIError on a bad escape such as %zz.
      const metricKey = decodeURIComponent(url.pathname.slice(prefix.length));
      parsed = parseMetricSeriesQuery(metricKey, url.searchParams);
    } catch (error) {
      if (error instanceof UnknownMetricError) return json({ error: "unknown_metric" }, 404);
      if (error instanceof ContractValidationError || error instanceof URIError) {
        return json({ error: "invalid_metric_query" }, 400);
      }
      throw error;
    }
    const observations = query.metricSeries(parsed);
    const response = json(observations);
    response.headers.set(
      "x-zepplens-truncated",
      String(hasRowsBeyondLimit(query, parsed, observations)),
    );
    return response;
  }
  return json({ error: "not_found" }, 404);
}

/**
 * True when the range holds rows past the last one returned in the requested order, so a
 * client can tell "the whole range" from "the first `limit` rows". Rows sharing the boundary
 * timestamp are counted so a cut between same-instant rows is still reported.
 */
function hasRowsBeyondLimit(
  query: HealthReadModel,
  input: MetricSeriesQueryContract,
  observations: readonly MetricObservationContract[],
): boolean {
  const last = observations.at(-1);
  if (!last || observations.length < input.limit) return false;
  const sameInstant = observations.filter((item) => item.observedAt === last.observedAt).length;
  const rest =
    input.order === "desc"
      ? { endAt: new Date(Date.parse(last.observedAt) + 1).toISOString(), startAt: input.startAt }
      : { endAt: input.endAt, startAt: last.observedAt };
  const limit = Math.min(sameInstant + 1, 10_000);
  return query.metricSeries({ ...input, ...rest, limit }).length > sameInstant;
}

function json(value: unknown, status = 200): Response {
  return Response.json(value, {
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-zepplens-api-version": healthApiVersion,
    },
    status,
  });
}

/** Plain-text 401/403/404/405/500 responses; Bun's own 413/431 never reach the handler. */
const plainHeaders = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

function unauthorized(): Response {
  return new Response("Unauthorized", {
    headers: { ...plainHeaders, "www-authenticate": "Bearer" },
    status: 401,
  });
}

function forbidden(): Response {
  return new Response("Forbidden", { headers: plainHeaders, status: 403 });
}

function isAuthorized(request: Request, token: string | undefined): boolean {
  if (!token) return true;
  const header = request.headers.get("authorization");
  if (!header?.startsWith("Bearer ")) return false;
  const candidate = header.slice("Bearer ".length);
  if (candidate.length !== token.length) return false;
  let difference = 0;
  for (let index = 0; index < token.length; index += 1) {
    difference |= token.charCodeAt(index) ^ candidate.charCodeAt(index);
  }
  return difference === 0;
}
