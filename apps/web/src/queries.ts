import { queryOptions } from "@tanstack/react-query";
import { maxCoverageLimit } from "@zepplens/contracts";
import { ApiError, fetchCoverage, fetchMetricSeries, fetchStatus } from "./api";

type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function shouldRetry(failureCount: number, error: Error): boolean {
  if (error instanceof ApiError && error.status === 401) return false;
  return failureCount < 1;
}

export function statusQueryOptions(fetcher?: Fetcher) {
  return queryOptions({
    queryFn: () => fetchStatus(fetcher),
    queryKey: ["status"],
    refetchInterval: (query) =>
      query.state.error instanceof ApiError && query.state.error.status === 401 ? false : 30_000,
    retry: shouldRetry,
    staleTime: 15_000,
  });
}

export function metricQueryOptions(
  metricKey: string,
  range: { endAt: string; startAt: string },
  fetcher?: Fetcher,
) {
  return queryOptions({
    queryFn: () => fetchMetricSeries({ ...range, limit: 10_000, metricKey }, fetcher),
    queryKey: ["metrics", metricKey, range.startAt, range.endAt],
    retry: shouldRetry,
    staleTime: 60_000,
  });
}

/**
 * Coverage intervals for one metric, or every metric when omitted: at most 1000, latest-ending
 * first, so a truncated read drops the oldest time rather than the most recent days.
 */
export function coverageQueryOptions(
  range: { endAt: string; startAt: string },
  metricKey?: string,
  fetcher?: Fetcher,
) {
  return queryOptions({
    queryFn: () =>
      fetchCoverage({ ...range, limit: maxCoverageLimit, metricKey, order: "desc" }, fetcher),
    queryKey: ["coverage", metricKey ?? "*", range.startAt, range.endAt],
    retry: shouldRetry,
    staleTime: 60_000,
  });
}
