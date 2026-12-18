import { McpServer } from "@modelcontextprotocol/server";
import type {
  CoverageEvidence,
  HealthCoverageReadModel,
  HealthReadModel,
} from "@zepplens/application";
import {
  archiveHealthStatusSchema,
  calendarDateSchema,
  canonicalTimestampSchema,
  coverageIntervalSchema,
  coverageMetricKeys,
  coverageResponseSchema,
  coverageStateSchema,
  dailyMetricKeys,
  healthMetricKeys,
  type MetricObservationContract,
  maxCoverageLimit,
  maxQueryRangeMilliseconds,
  metricKeySchema,
  metricObservationSchema,
  sleepMetricKeys,
  workoutIdSchema,
  workoutPageSchema,
  workoutSchema,
  zepplensVersion,
} from "@zepplens/contracts";
import { z } from "zod";

const missingSemantics =
  "Missing values: a stored missing point keeps its reason (not_fetched, not_provided, source_gap, or unsupported) and zero is an observed value; absent data is an empty array, never zero.";
const coverageSemantics =
  "Coverage states are fetched_present, fetched_empty, failed, or not_fetched (no coverage record: never fetched).";
const calendarDaySemantics = `A day is the archive's own calendar day in the sync time zone recorded with its coverage (window.basis sync_time_zone, daylight-saving aware); utcOffsetMinutes is used only for a day the archive has no record of (window.basis utc_offset, window = date 00:00 minus the offset). A date synced in several time zones (after travel) is read from window.timeZone alone; window.otherTimeZones lists the others that also hold it. window gives the exact UTC interval read and the offset in effect at its start, and coverage gives each metric key's state for that day. ${coverageSemantics}`;
const readOnlyAnnotations = {
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
  readOnlyHint: true,
} as const;
const dayMilliseconds = 24 * 60 * 60 * 1_000;
// Local midnight lies within UTC-14..UTC+14 of the same calendar date at 00:00Z.
const maxZoneOffsetMilliseconds = 14 * 60 * 60 * 1_000;
const maxArchiveRows = 1_000;
/** Every non-daily metric a source writes: heart, body, recovery, training-load, and VO2. */
const recoveryMetricKeys = healthMetricKeys.filter(
  (key) => !(dailyMetricKeys as readonly string[]).includes(key),
);

const utcOffsetSchema = z.number().int().min(-840).max(840);
const metricMapSchema = z.record(z.string(), z.array(metricObservationSchema));
const dayWindowSchema = z.object({
  basis: z.enum(["sync_time_zone", "utc_offset"]),
  endAt: canonicalTimestampSchema,
  otherTimeZones: z.array(z.string()),
  startAt: canonicalTimestampSchema,
  timeZone: z.string().nullable(),
  utcOffsetMinutes: z.number().int(),
});
const calendarDaySchema = {
  coverage: z.record(z.string(), coverageStateSchema),
  date: calendarDateSchema,
  metrics: metricMapSchema,
  window: dayWindowSchema,
};

export type ZeppLensArchive = HealthReadModel & HealthCoverageReadModel;

/** Looks the archive up again on every tool call; null until the first sync creates it. */
export type ZeppLensArchiveResolver = () =>
  | ZeppLensArchive
  | null
  | Promise<ZeppLensArchive | null>;

export const noArchiveMessage =
  "No ZeppLens archive yet. Ask the user to run `zepplens setup --open` and `zepplens sync`.";

export function createZeppLensMcpServer(
  archive: ZeppLensArchive | ZeppLensArchiveResolver,
): McpServer {
  const server = new McpServer({ name: "zepplens", version: zepplensVersion });
  const resolveArchive = typeof archive === "function" ? archive : () => archive;
  const withArchive =
    <Args extends unknown[], Result>(
      handler: (query: ZeppLensArchive, ...args: Args) => Promise<Result>,
    ) =>
    async (...args: Args): Promise<Result | ReturnType<typeof noArchiveResult>> => {
      const query = await resolveArchive();
      return query ? handler(query, ...args) : noArchiveResult();
    };

  server.registerTool(
    "health_status",
    {
      annotations: readOnlyAnnotations,
      description: `Return local record counts, data-health coverage count, and last-sync status. Times are UTC ISO 8601 timestamps. ${missingSemantics}`,
      inputSchema: z.object({}).strict(),
      outputSchema: archiveHealthStatusSchema,
      title: "Health archive status",
    },
    withArchive(async (query) => {
      const status = query.status();
      return toolResult({ counts: status.counts, lastSync: status.lastSync });
    }),
  );

  server.registerTool(
    "metric_series",
    {
      annotations: readOnlyAnnotations,
      description: `Read one metric over a half-open [startAt, endAt) UTC range of at most 366 days, oldest first. Units are returned on every observation. Limit is 1-1000; when more observations exist, truncated is true and nextStartAt is the startAt that continues the series without repeating or skipping a row. A page never splits the observations sharing one observedAt (one per unit), so it may end early, or exceed limit only when one instant alone holds more than limit observations. coverage lists up to 1000 of the metric's coverage intervals overlapping the range (coverageTruncated marks a cut); time no interval covers was never fetched (not_fetched). ${coverageSemantics} ${missingSemantics}`,
      inputSchema: boundedSeriesSchema(1_000),
      outputSchema: z.object({
        coverage: z.array(coverageIntervalSchema),
        coverageTruncated: z.boolean(),
        nextStartAt: canonicalTimestampSchema.nullable(),
        observations: z.array(metricObservationSchema),
        truncated: z.boolean(),
      }),
      title: "Metric series",
    },
    withArchive(async (query, input) => {
      assertBoundedRange(input.startAt, input.endAt);
      if (!(healthMetricKeys as readonly string[]).includes(input.metricKey)) {
        return unknownMetric(input.metricKey, healthMetricKeys);
      }
      const coverage = readBoundedCoverage(query, { ...input, limit: 1_000 });
      return toolResult({
        ...readBoundedSeries(query, input),
        coverage: coverage.intervals,
        coverageTruncated: coverage.truncated,
      });
    }),
  );

  server.registerTool(
    "daily_summary",
    {
      annotations: readOnlyAnnotations,
      description: `Read daily movement and sleep summary metrics for one YYYY-MM-DD calendar day; utcOffsetMinutes (-840 to 840) is the fallback offset. Units are returned per observation. ${calendarDaySemantics} ${missingSemantics}`,
      inputSchema: z
        .object({ date: calendarDateSchema, utcOffsetMinutes: utcOffsetSchema })
        .strict(),
      outputSchema: z.object({ ...calendarDaySchema, utcOffsetMinutes: utcOffsetSchema }),
      title: "Daily health summary",
    },
    withArchive(async (query, { date, utcOffsetMinutes }) =>
      toolResult({
        ...readCalendarDays(query, dailyMetricKeys, [date], utcOffsetMinutes)[0],
        utcOffsetMinutes,
      }),
    ),
  );

  server.registerTool(
    "sleep_sessions",
    {
      annotations: readOnlyAnnotations,
      description: `List daily sleep summaries for up to 31 inclusive YYYY-MM-DD dates, one session per date; utcOffsetMinutes is the fallback offset. Limit is 1-31 dates; when it cuts the range, truncated is true and nextStartDate is the startDate that continues it. Each metric keeps its source unit. ${calendarDaySemantics} ${missingSemantics}`,
      inputSchema: z
        .object({
          endDate: calendarDateSchema,
          limit: z.number().int().min(1).max(31).default(31),
          startDate: calendarDateSchema,
          utcOffsetMinutes: utcOffsetSchema,
        })
        .strict(),
      outputSchema: z.object({
        nextStartDate: calendarDateSchema.nullable(),
        sessions: z.array(z.object(calendarDaySchema)),
        truncated: z.boolean(),
      }),
      title: "Sleep sessions",
    },
    withArchive(async (query, { endDate, limit, startDate, utcOffsetMinutes }) => {
      const dates = calendarDates(startDate, endDate);
      const truncated = dates.length > limit;
      return toolResult({
        nextStartDate: truncated ? (dates[limit] ?? null) : null,
        sessions: readCalendarDays(query, sleepMetricKeys, dates.slice(0, limit), utcOffsetMinutes),
        truncated,
      });
    }),
  );

  server.registerTool(
    "sleep_detail",
    {
      annotations: readOnlyAnnotations,
      description: `Read total, deep, light, and awake sleep values for one YYYY-MM-DD calendar day; utcOffsetMinutes is the fallback offset. A night counts on its wake-up day. Units come from the local source. ${calendarDaySemantics} ${missingSemantics}`,
      inputSchema: z
        .object({ date: calendarDateSchema, utcOffsetMinutes: utcOffsetSchema })
        .strict(),
      outputSchema: z.object({ ...calendarDaySchema, utcOffsetMinutes: utcOffsetSchema }),
      title: "Sleep detail",
    },
    withArchive(async (query, { date, utcOffsetMinutes }) =>
      toolResult({
        ...readCalendarDays(query, sleepMetricKeys, [date], utcOffsetMinutes)[0],
        utcOffsetMinutes,
      }),
    ),
  );

  server.registerTool(
    "workout_list",
    {
      annotations: readOnlyAnnotations,
      description: `List archived workouts over a half-open UTC range of at most 366 days, bounded to 1-100 items. Items are newest first (startedAt descending). Follow nextOffset for pagination. Distances are meters, duration seconds, energy kcal, heart rate bpm; routes are excluded. fetchedUntil is the end of the gap-free fetched coverage starting at startAt (capped at endAt), or null when startAt was never fetched; time from fetchedUntil to endAt was never synced and may hold workouts. state is fetched_present when items exist, else fetched_empty (whole range fetched, no workouts), partially_fetched (no workouts before fetchedUntil, the rest unknown) or not_fetched. ${missingSemantics}`,
      inputSchema: z
        .object({
          endAt: canonicalTimestampSchema,
          limit: z.number().int().min(1).max(100).default(50),
          offset: z.number().int().min(0).max(100000).default(0),
          startAt: canonicalTimestampSchema,
        })
        .strict(),
      outputSchema: workoutPageSchema,
      title: "Workout list",
    },
    withArchive(async (query, { endAt, startAt, limit, offset }) => {
      assertBoundedRange(startAt, endAt);
      return toolResult(query.workouts({ endAt, startAt, limit, offset }));
    }),
  );

  server.registerTool(
    "workout_detail",
    {
      annotations: readOnlyAnnotations,
      description: `Read one archived workout by opaque local identifier, or null if absent. Includes summary details: seconds, meters, kcal and bpm; no precise routes. detailState records whether the source detail endpoint was available. ${missingSemantics}`,
      inputSchema: z.object({ workoutId: workoutIdSchema }).strict(),
      outputSchema: z.object({ workout: workoutSchema.nullable() }),
      title: "Workout detail",
    },
    withArchive(async (query, { workoutId }) => toolResult({ workout: query.workout(workoutId) })),
  );

  server.registerTool(
    "recovery_metrics",
    {
      annotations: readOnlyAnnotations,
      description: `Read available heart, body, recovery, training-load, and VO2 metrics over a half-open UTC range of at most 366 days, oldest first, up to limit (1-1000) observations per metric, paged like metric_series. truncated[key] is true when that metric had more, and nextStartAt[key] is the startAt that continues it (use metric_series). An empty array does not say whether the stream was fetched; metric_series and data_coverage carry coverage (not_fetched, fetched_empty, ...). No recovery claims are invented. ${missingSemantics}`,
      inputSchema: z
        .object({
          endAt: canonicalTimestampSchema,
          limit: z.number().int().min(1).max(1_000).default(1_000),
          startAt: canonicalTimestampSchema,
        })
        .strict(),
      outputSchema: z.object({
        metrics: metricMapSchema,
        nextStartAt: z.record(z.string(), canonicalTimestampSchema.nullable()),
        truncated: z.record(z.string(), z.boolean()),
      }),
      title: "Recovery and body metrics",
    },
    withArchive(async (query, { endAt, limit, startAt }) => {
      assertBoundedRange(startAt, endAt);
      const series = recoveryMetricKeys.map(
        (metricKey) =>
          [metricKey, readBoundedSeries(query, { endAt, limit, metricKey, startAt })] as const,
      );
      return toolResult({
        metrics: Object.fromEntries(series.map(([key, read]) => [key, read.observations])),
        nextStartAt: Object.fromEntries(series.map(([key, read]) => [key, read.nextStartAt])),
        truncated: Object.fromEntries(series.map(([key, read]) => [key, read.truncated])),
      });
    }),
  );

  server.registerTool(
    "data_coverage",
    {
      annotations: readOnlyAnnotations,
      description: `Read source coverage intervals overlapping a half-open UTC range of at most 366 days, optionally for one metric, ordered by start, bounded to 1-1000 intervals; truncated is true when more exist. ${coverageSemantics} ${missingSemantics}`,
      inputSchema: z
        .object({
          endAt: canonicalTimestampSchema,
          limit: z.number().int().min(1).max(maxCoverageLimit).default(maxCoverageLimit),
          metricKey: metricKeySchema.optional(),
          startAt: canonicalTimestampSchema,
        })
        .strict(),
      outputSchema: coverageResponseSchema,
      title: "Data coverage intervals",
    },
    withArchive(async (query, input) => {
      assertBoundedRange(input.startAt, input.endAt);
      const { metricKey } = input;
      if (
        metricKey !== undefined &&
        !(coverageMetricKeys as readonly string[]).includes(metricKey)
      ) {
        return unknownMetric(metricKey, coverageMetricKeys);
      }
      return toolResult(readBoundedCoverage(query, input));
    }),
  );

  return server;
}

function boundedSeriesSchema(maxLimit: number) {
  return z
    .object({
      endAt: canonicalTimestampSchema,
      limit: z.number().int().min(1).max(maxLimit).default(maxLimit),
      metricKey: metricKeySchema,
      startAt: canonicalTimestampSchema,
    })
    .strict();
}

function readBoundedSeries(
  query: HealthReadModel,
  input: { endAt: string; limit: number; metricKey: string; startAt: string },
): { nextStartAt: string | null; observations: MetricObservationContract[]; truncated: boolean } {
  const rows = query.metricSeries({ ...input, limit: input.limit + 1 });
  const next = rows[input.limit];
  if (next === undefined) return { nextStartAt: null, observations: rows, truncated: false };
  // nextStartAt resumes at an instant, so a page never splits the rows sharing one observedAt
  // (one per unit): it ends before the cut instant, which the next page then reads whole.
  const before = rows.slice(0, input.limit).filter((row) => row.observedAt < next.observedAt);
  if (before.length > 0) {
    return { nextStartAt: next.observedAt, observations: before, truncated: true };
  }
  // A single instant holds more than limit rows: return all of them so paging still progresses.
  const tail = query.metricSeries({ ...input, limit: maxArchiveRows, startAt: next.observedAt });
  const instant = tail.filter((row) => row.observedAt === next.observedAt);
  const after = tail.find((row) => row.observedAt !== next.observedAt);
  if (after === undefined && tail.length >= maxArchiveRows) {
    throw new Error("Too many archived rows share one instant to page the series");
  }
  return {
    nextStartAt: after?.observedAt ?? null,
    observations: instant,
    truncated: after !== undefined,
  };
}

function readBoundedCoverage(
  query: HealthCoverageReadModel,
  input: { endAt: string; limit: number; metricKey?: string | undefined; startAt: string },
): { intervals: CoverageEvidence[]; truncated: boolean } {
  const rows = query.coverage({
    endAt: input.endAt,
    limit: input.limit + 1,
    startAt: input.startAt,
    ...(input.metricKey ? { metricKey: input.metricKey } : {}),
  });
  return { intervals: rows.slice(0, input.limit), truncated: rows.length > input.limit };
}

interface DayWindow {
  basis: "sync_time_zone" | "utc_offset";
  endAt: string;
  /** Other sync time zones whose archive also holds this date; their values are not included. */
  otherTimeZones: string[];
  startAt: string;
  timeZone: string | null;
  utcOffsetMinutes: number;
}

/**
 * The `daily:<zone>` days recorded for one date, one per zone, chosen one first: the zone with the
 * most keys holding fetched data, then the earliest local midnight. After travel or a time-zone
 * change the archive can hold the same date in several zones over overlapping UTC windows.
 */
function syncTimeZoneDays(
  syncDays: ReadonlyArray<CoverageEvidence & { date: string | null }>,
  date: string,
): Array<{ endAt: string; sourceScope: string; startAt: string }> {
  const scopes = new Map<string, { endAt: string; present: number; startAt: string }>();
  for (const interval of syncDays) {
    if (interval.date !== date) continue;
    const scope = scopes.get(interval.sourceScope) ?? { ...interval, present: 0 };
    if (interval.state === "fetched_present") scope.present += 1;
    scopes.set(interval.sourceScope, scope);
  }
  return [...scopes]
    .sort(
      ([leftScope, left], [rightScope, right]) =>
        right.present - left.present ||
        Date.parse(left.startAt) - Date.parse(right.startAt) ||
        (leftScope < rightScope ? -1 : 1),
    )
    .map(([sourceScope, { endAt, startAt }]) => ({ endAt, sourceScope, startAt }));
}

/**
 * Attributes daily points to calendar days the way the archive recorded them. The band source
 * stores each day's points at local midnight of the sync time zone and writes one coverage
 * interval per daily key spanning exactly that local day, with scope `daily:<IANA zone>`. Those
 * intervals are the source of truth for which UTC window is which date, including 23- and 25-hour
 * days. A date held in several zones is read from one of them (see `syncTimeZoneDays`), without
 * another zone's points that fall inside its window. Only a date with no such interval falls back
 * to the caller's fixed offset, and then a point inside another date's interval is never borrowed.
 */
function readCalendarDays(
  query: HealthReadModel & HealthCoverageReadModel,
  metricKeys: readonly string[],
  dates: readonly string[],
  utcOffsetMinutes: number,
): Array<{
  coverage: Record<string, CoverageEvidence["state"]>;
  date: string;
  metrics: Record<string, MetricObservationContract[]>;
  window: DayWindow;
}> {
  const first = dates[0];
  const last = dates.at(-1);
  if (first === undefined || last === undefined) return [];
  const range = {
    endAt: new Date(
      Date.parse(`${last}T00:00:00.000Z`) + dayMilliseconds + maxZoneOffsetMilliseconds,
    ).toISOString(),
    startAt: new Date(
      Date.parse(`${first}T00:00:00.000Z`) - maxZoneOffsetMilliseconds,
    ).toISOString(),
  };
  const archived = metricKeys.map((metricKey) => {
    const intervals = query.coverage({ ...range, limit: maxArchiveRows, metricKey });
    const points = query.metricSeries({ ...range, limit: maxArchiveRows, metricKey });
    if (intervals.length >= maxArchiveRows || points.length >= maxArchiveRows) {
      throw new Error("Too many archived rows to attribute calendar days");
    }
    return {
      intervals: intervals.map((interval) => ({ ...interval, date: syncCalendarDate(interval) })),
      metricKey,
      points,
    };
  });
  const syncDays = archived.flatMap(({ intervals }) =>
    intervals.filter((interval) => interval.date !== null),
  );
  return dates.map((date) => {
    const [syncDay, ...otherScopes] = syncTimeZoneDays(syncDays, date);
    // Another zone's day stores its points at that zone's midnight, which can fall inside this one.
    const foreignStarts = new Set(
      syncDay
        ? syncDays
            .filter(
              (interval) =>
                interval.sourceScope !== syncDay.sourceScope &&
                interval.startAt !== syncDay.startAt,
            )
            .map((interval) => interval.startAt)
        : [],
    );
    const window: DayWindow = syncDay
      ? {
          basis: "sync_time_zone",
          endAt: syncDay.endAt,
          otherTimeZones: otherScopes.map(({ sourceScope }) => sourceScope.slice("daily:".length)),
          startAt: syncDay.startAt,
          timeZone: syncDay.sourceScope.slice("daily:".length),
          utcOffsetMinutes: offsetMinutesAt(date, syncDay.startAt),
        }
      : {
          basis: "utc_offset",
          ...fixedOffsetDay(date, utcOffsetMinutes),
          otherTimeZones: [],
          timeZone: null,
          utcOffsetMinutes,
        };
    const coverage: Record<string, CoverageEvidence["state"]> = {};
    const metrics: Record<string, MetricObservationContract[]> = {};
    for (const { intervals, metricKey, points } of archived) {
      const own = syncDay
        ? intervals.find(
            (interval) =>
              interval.sourceScope === syncDay.sourceScope && interval.startAt === syncDay.startAt,
          )
        : intervals.find(
            (interval) =>
              interval.date === null &&
              interval.startAt <= window.startAt &&
              interval.endAt >= window.endAt,
          );
      coverage[metricKey] = own?.state ?? "not_fetched";
      const otherDays = intervals.filter(
        (interval) => interval.date !== null && interval.date !== date,
      );
      metrics[metricKey] = points.filter(
        (point) =>
          point.observedAt >= window.startAt &&
          point.observedAt < window.endAt &&
          (syncDay !== undefined
            ? !foreignStarts.has(point.observedAt)
            : !otherDays.some(
                (interval) =>
                  point.observedAt >= interval.startAt && point.observedAt < interval.endAt,
              )),
      );
    }
    return { coverage, date, metrics, window };
  });
}

/** The calendar date a `daily:<zone>` interval spans, or null when it is not one whole local day. */
function syncCalendarDate(interval: CoverageEvidence): string | null {
  if (!interval.sourceScope.startsWith("daily:")) return null;
  const timeZone = interval.sourceScope.slice("daily:".length);
  const start = localDateTime(interval.startAt, timeZone);
  const end = localDateTime(interval.endAt, timeZone);
  if (!start || !end || start.time !== "00:00:00" || end.time !== "00:00:00") return null;
  return addCalendarDays(start.date, 1) === end.date ? start.date : null;
}

const localFormatters = new Map<string, Intl.DateTimeFormat | null>();

function localDateTime(instant: string, timeZone: string): { date: string; time: string } | null {
  let formatter = localFormatters.get(timeZone);
  if (formatter === undefined) {
    try {
      formatter = new Intl.DateTimeFormat("en-CA", {
        day: "2-digit",
        hour: "2-digit",
        hourCycle: "h23",
        minute: "2-digit",
        month: "2-digit",
        second: "2-digit",
        timeZone,
        year: "numeric",
      });
    } catch {
      formatter = null;
    }
    localFormatters.set(timeZone, formatter);
  }
  if (!formatter) return null;
  const parts = Object.fromEntries(
    formatter.formatToParts(new Date(instant)).map((part) => [part.type, part.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}:${parts.second}`,
  };
}

function offsetMinutesAt(date: string, localMidnight: string): number {
  return (Date.parse(`${date}T00:00:00.000Z`) - Date.parse(localMidnight)) / 60_000;
}

function fixedOffsetDay(
  date: string,
  utcOffsetMinutes: number,
): { endAt: string; startAt: string } {
  const start = Date.parse(`${date}T00:00:00.000Z`) - utcOffsetMinutes * 60_000;
  return {
    endAt: new Date(start + dayMilliseconds).toISOString(),
    startAt: new Date(start).toISOString(),
  };
}

function addCalendarDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * dayMilliseconds)
    .toISOString()
    .slice(0, 10);
}

function calendarDates(startDate: string, endDate: string): string[] {
  const start = Date.parse(`${startDate}T00:00:00.000Z`);
  const end = Date.parse(`${endDate}T00:00:00.000Z`);
  if (start > end || end - start >= 31 * dayMilliseconds) {
    throw new Error("Sleep date range must contain at most 31 ordered calendar days");
  }
  const dates: string[] = [];
  for (let day = start; day <= end; day += dayMilliseconds) {
    dates.push(new Date(day).toISOString().slice(0, 10));
  }
  return dates;
}

function assertBoundedRange(startAt: string, endAt: string): void {
  const start = Date.parse(startAt);
  const end = Date.parse(endAt);
  if (start >= end || end - start > maxQueryRangeMilliseconds) {
    throw new Error("Time range must be ordered and no longer than 366 days");
  }
}

/** An unknown key is an error, not an empty series that would read as "never fetched". */
function unknownMetric(metricKey: string, knownKeys: readonly string[]) {
  return {
    content: [
      {
        text: `Unknown metric key "${metricKey}": not a ZeppLens metric. Known keys: ${knownKeys.join(", ")}`,
        type: "text" as const,
      },
    ],
    isError: true,
  };
}

/** A tool error, not a server failure: the client stays connected and the model reads the hint. */
function noArchiveResult() {
  return { content: [{ text: noArchiveMessage, type: "text" as const }], isError: true };
}

function toolResult(structuredContent: Record<string, unknown>) {
  return {
    content: [{ text: JSON.stringify(structuredContent), type: "text" as const }],
    structuredContent,
  };
}
