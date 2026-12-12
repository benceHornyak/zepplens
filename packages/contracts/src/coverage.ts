import { z } from "zod";
import { ContractValidationError, healthMetricKeys, UnknownMetricError } from "./health-api";
import { canonicalTimestampSchema, maxQueryRangeMilliseconds, metricKeySchema } from "./primitives";

export const coverageStates = [
  "not_fetched",
  "fetched_empty",
  "fetched_present",
  "failed",
] as const;
export const coverageStateSchema = z.enum(coverageStates);
/**
 * Every key a ZeppLens source can write coverage for: the health metric keys plus the extended
 * source's `workouts` marker. A coverage query for anything else is unknown rather than empty.
 */
export const coverageMetricKeys = [...healthMetricKeys, "workouts"] as const;
export const maxCoverageLimit = 1_000;
const coverageParameters = new Set(["endAt", "limit", "metricKey", "order", "startAt"]);

/**
 * `asc` (default) returns the earliest-starting `limit` intervals first; `desc` returns the
 * latest-ending `limit` intervals first, so a truncated read still holds every interval that
 * overlaps the time after the oldest returned `endAt`.
 */
export const coverageOrders = ["asc", "desc"] as const;
export type CoverageOrderContract = (typeof coverageOrders)[number];

export const coverageQuerySchema = z
  .object({
    startAt: canonicalTimestampSchema,
    endAt: canonicalTimestampSchema,
    limit: z.number().int().min(1).max(maxCoverageLimit),
    metricKey: metricKeySchema.optional(),
    order: z.enum(coverageOrders).optional(),
  })
  .strict()
  .refine(
    (q) =>
      Date.parse(q.endAt) > Date.parse(q.startAt) &&
      Date.parse(q.endAt) - Date.parse(q.startAt) <= maxQueryRangeMilliseconds,
    "Range must be positive and at most 366 days",
  );
export const coverageIntervalSchema = z
  .object({
    endAt: canonicalTimestampSchema,
    metricKey: metricKeySchema,
    sourceScope: z.string().min(1).max(256),
    startAt: canonicalTimestampSchema,
    state: coverageStateSchema,
  })
  .strict();
/** `truncated` is true when the range holds more intervals than `intervals` returned. */
export const coverageResponseSchema = z
  .object({
    intervals: z.array(coverageIntervalSchema).max(maxCoverageLimit),
    truncated: z.boolean(),
  })
  .strict();
export interface CoverageQueryContract {
  endAt: string;
  limit: number;
  metricKey?: string;
  order?: CoverageOrderContract;
  startAt: string;
}
export type CoverageIntervalContract = z.infer<typeof coverageIntervalSchema>;
export type CoverageResponseContract = z.infer<typeof coverageResponseSchema>;

/**
 * Parses `?startAt&endAt[&limit][&metricKey][&order]`, rejecting unknown or repeated parameters.
 * A well-formed `metricKey` outside `coverageMetricKeys` throws `UnknownMetricError`.
 */
export function parseCoverageQuery(search: URLSearchParams): CoverageQueryContract {
  const names = [...search.keys()];
  if (names.some((name) => !coverageParameters.has(name)) || new Set(names).size !== names.length) {
    throw new ContractValidationError("Unknown or repeated coverage query parameter");
  }
  const limitSource = search.get("limit") ?? String(maxCoverageLimit);
  if (!/^\d+$/.test(limitSource)) {
    throw new ContractValidationError("Coverage query limit must be an integer");
  }
  const metricKey = search.get("metricKey");
  const order = search.get("order");
  const parsed = coverageQuerySchema.safeParse({
    endAt: search.get("endAt"),
    limit: Number(limitSource),
    startAt: search.get("startAt"),
    ...(metricKey === null ? {} : { metricKey }),
    ...(order === null ? {} : { order }),
  });
  if (!parsed.success) throw new ContractValidationError("Coverage query is invalid");
  if (metricKey !== null && !(coverageMetricKeys as readonly string[]).includes(metricKey)) {
    throw new UnknownMetricError();
  }
  const { endAt, limit, startAt } = parsed.data;
  return {
    endAt,
    limit,
    startAt,
    ...(metricKey === null ? {} : { metricKey }),
    ...(parsed.data.order === undefined ? {} : { order: parsed.data.order }),
  };
}

export interface MetricCoverageSummary {
  failed: number;
  fetchedEmpty: number;
  fetchedPresent: number;
  metricKey: string;
  notFetched: number;
  /** Time inside the window that no coverage interval of this metric overlaps: never fetched. */
  uncoveredMilliseconds: number;
}

/**
 * Counts coverage intervals per state for each metric. `metricKeys` are always listed, even with
 * no interval, so a stream that was never fetched stays visible; other keys follow in order.
 */
export function summarizeCoverage(
  intervals: readonly CoverageIntervalContract[],
  range: { endAt: string; startAt: string },
  metricKeys: readonly string[] = [],
): MetricCoverageSummary[] {
  const windowStart = Date.parse(range.startAt);
  const windowEnd = Date.parse(range.endAt);
  const keys = [...new Set([...metricKeys, ...intervals.map((item) => item.metricKey).sort()])];
  return keys.map((metricKey) => {
    const own = intervals.filter((item) => item.metricKey === metricKey);
    const count = (state: CoverageIntervalContract["state"]) =>
      own.filter((item) => item.state === state).length;
    const spans = own
      .map((item) => [
        Math.max(windowStart, Date.parse(item.startAt)),
        Math.min(windowEnd, Date.parse(item.endAt)),
      ])
      .filter(([start = 0, end = 0]) => end > start)
      .sort((left, right) => (left[0] ?? 0) - (right[0] ?? 0));
    let covered = 0;
    let cursor = windowStart;
    for (const [start = 0, end = 0] of spans) {
      const from = Math.max(cursor, start);
      if (end > from) covered += end - from;
      cursor = Math.max(cursor, end);
    }
    return {
      failed: count("failed"),
      fetchedEmpty: count("fetched_empty"),
      fetchedPresent: count("fetched_present"),
      metricKey,
      notFetched: count("not_fetched"),
      uncoveredMilliseconds: Math.max(0, windowEnd - windowStart - covered),
    };
  });
}

/**
 * The part of `range` a newest-first (`order=desc`) coverage read fully describes. A complete
 * read describes all of it. A truncated one holds every interval ending after its oldest returned
 * `endAt`, so it describes only the time from there to `range.endAt`; intervals that end at or
 * before that instant are dropped, since their neighbours may be the ones cut off.
 */
export function newestCompleteCoverage(
  response: CoverageResponseContract,
  range: { endAt: string; startAt: string },
): {
  intervals: CoverageIntervalContract[];
  range: { endAt: string; startAt: string };
  truncated: boolean;
} {
  if (!response.truncated) return { intervals: response.intervals, range, truncated: false };
  const oldestEnd = Math.min(...response.intervals.map((item) => Date.parse(item.endAt)));
  if (!Number.isFinite(oldestEnd) || oldestEnd <= Date.parse(range.startAt)) {
    return { intervals: response.intervals, range, truncated: true };
  }
  return {
    intervals: response.intervals.filter((item) => Date.parse(item.endAt) > oldestEnd),
    range: { endAt: range.endAt, startAt: new Date(oldestEnd).toISOString() },
    truncated: true,
  };
}
