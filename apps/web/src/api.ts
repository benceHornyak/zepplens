import {
  type CoverageOrderContract,
  type CoverageResponseContract,
  coverageResponseSchema,
  type HealthStatusContract,
  type MetricObservationContract,
  parseHealthStatus,
  parseMetricObservations,
  type WorkoutQuery,
  workoutPageSchema,
} from "@zepplens/contracts";

import { createDemoFetch, isDemo } from "./demo";

const demoFetch = isDemo ? createDemoFetch(Date.now()) : null;
type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

let apiToken: string | null = null;

/** Keeps an optional LAN bearer token in memory only (never persisted to storage or cookies). */
export function setApiToken(token: string | null): void {
  const normalized = token?.trim() ?? "";
  apiToken = normalized.length > 0 ? normalized : null;
}

export function getApiToken(): string | null {
  return apiToken;
}

export function apiHeaders(): Record<string, string> {
  return apiToken
    ? { accept: "application/json", authorization: `Bearer ${apiToken}` }
    : { accept: "application/json" };
}

async function assertOk(response: Response): Promise<void> {
  if (response.ok) return;
  try {
    await response.body?.cancel();
  } catch {
    // Ignore cancellation errors on synthetic test responses.
  }
  throw new ApiError(response.status);
}

export async function fetchWorkouts(input: WorkoutQuery, fetcher: Fetcher = demoFetch ?? fetch) {
  const search = new URLSearchParams({
    startAt: input.startAt,
    endAt: input.endAt,
    limit: String(input.limit),
    offset: String(input.offset ?? 0),
  });
  const response = await fetcher(`/api/v1/workouts?${search}`, {
    headers: apiHeaders(),
  });
  await assertOk(response);
  return workoutPageSchema.parse(await response.json());
}

export async function fetchCoverage(
  input: {
    endAt: string;
    limit: number;
    metricKey?: string | undefined;
    order?: CoverageOrderContract | undefined;
    startAt: string;
  },
  fetcher: Fetcher = demoFetch ?? fetch,
): Promise<CoverageResponseContract> {
  const search = new URLSearchParams({
    startAt: input.startAt,
    endAt: input.endAt,
    limit: String(input.limit),
    ...(input.metricKey ? { metricKey: input.metricKey } : {}),
    ...(input.order ? { order: input.order } : {}),
  });
  const response = await fetcher(`/api/v1/coverage?${search}`, {
    headers: apiHeaders(),
  });
  await assertOk(response);
  return coverageResponseSchema.parse(await response.json());
}

export class ApiError extends Error {
  constructor(readonly status: number) {
    super(`Local API request failed with status ${status}`);
    this.name = "ApiError";
  }
}

export async function fetchStatus(
  fetcher: Fetcher = demoFetch ?? fetch,
): Promise<HealthStatusContract> {
  const response = await fetcher("/api/v1/status", { headers: apiHeaders() });
  await assertOk(response);
  return parseHealthStatus(await response.json());
}

export interface MetricSeriesRead {
  observations: MetricObservationContract[];
  /** The range holds older observations than these (`x-zepplens-truncated: true`). */
  truncated: boolean;
}

/**
 * The newest `limit` observations in the range, returned oldest-first for charts. Asking
 * newest-first means a dense stream that exceeds `limit` loses its oldest samples, never the
 * latest value the dashboard shows; `truncated` says when that happened.
 */
export async function fetchMetricSeries(
  input: { endAt: string; limit: number; metricKey: string; startAt: string },
  fetcher: Fetcher = demoFetch ?? fetch,
): Promise<MetricSeriesRead> {
  const search = new URLSearchParams({
    endAt: input.endAt,
    limit: String(input.limit),
    order: "desc",
    startAt: input.startAt,
  });
  const response = await fetcher(`/api/v1/metrics/${input.metricKey}?${search}`, {
    headers: apiHeaders(),
  });
  await assertOk(response);
  return {
    observations: parseMetricObservations(await response.json()).reverse(),
    truncated: response.headers.get("x-zepplens-truncated") === "true",
  };
}
