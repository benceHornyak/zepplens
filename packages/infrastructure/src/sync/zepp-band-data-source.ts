import type {
  MetricObservation,
  RawHealthRecord,
  SyncBatch,
  SyncCursor,
  SyncDataSource,
} from "@zepplens/application";
import { type DailyMetricKey, dailyMetricKeys, zepplensVersion } from "@zepplens/contracts";
import { missing, type ObservedValue, observed } from "@zepplens/domain";
import { validateRegionOrigin } from "../auth";
import { awaitWithAbort } from "../network/await-with-abort";

const endpoint = "/v1/data/band_data.json";
const maxResponseBytes = 16 * 1_024 * 1_024;

interface ZeppBandCredentials {
  accountId: string;
  regionOrigin: string;
  token: string;
}

interface ZeppBandDataSourceOptions {
  /** Inclusive calendar start date (`YYYY-MM-DD`) for resumable backward backfill; leaves forward cursor untouched. */
  backfillFrom?: string | undefined;
  fetch?: (request: Request) => Promise<Response>;
  now?: () => Date;
  timeZone?: string;
}

export class ZeppSyncError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ZeppSyncError";
  }
}

export class ZeppBandDataSource implements SyncDataSource {
  readonly #accountId: string;
  readonly #backfillFrom: string | undefined;
  readonly #fetch: (request: Request) => Promise<Response>;
  readonly #now: () => Date;
  readonly #origin: string;
  readonly #timeZone: string;
  readonly #token: string;

  constructor(credentials: ZeppBandCredentials, options: ZeppBandDataSourceOptions = {}) {
    if (!/^\d{1,32}$/.test(credentials.accountId))
      throw new ZeppSyncError("Account metadata is invalid");
    if (!credentials.token || /[\r\n]/.test(credentials.token)) {
      throw new ZeppSyncError("Stored authentication is invalid");
    }
    this.#accountId = credentials.accountId;
    this.#origin = validateRegionOrigin(credentials.regionOrigin);
    this.#token = credentials.token;
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? (() => new Date());
    this.#timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    validateTimeZone(this.#timeZone);
    if (options.backfillFrom !== undefined) {
      parseCalendarDate(options.backfillFrom);
      this.#backfillFrom = options.backfillFrom;
    }
  }

  async *fetch(input: {
    cursors: readonly SyncCursor[];
    signal?: AbortSignal;
  }): AsyncIterable<SyncBatch> {
    const toDate = localDate(this.#now(), this.#timeZone);
    if (this.#backfillFrom !== undefined) {
      yield* this.#fetchBackfill(input.cursors, toDate, input.signal);
      return;
    }
    const storedCursor = input.cursors.find(
      (cursor) => cursor.endpoint === endpoint && cursor.sourceScope === `daily:${this.#timeZone}`,
    );
    const fromDate = storedCursor
      ? addCalendarDays(parseCalendarDate(storedCursor.value), -7)
      : addCalendarDays(parseCalendarDate(toDate), -29);
    // A day whose record carries no source offset borrows one for its heart-rate coverage: the
    // next fetched day's, else the newest earlier one's. Preferring the next day keeps the
    // borrowed window the same whether the day is the first or a later day of a run, so the
    // 7-day re-sync overlap does not leave two windows for one day. Such days wait, in order,
    // until the next offset arrives. With no offset in the whole run the window is the sync
    // time zone's day, which the repository replaces once a later sync places the day.
    let earlierOffset: number | undefined;
    const waiting: { days: ParsedDay[]; fetchedAt: string; windowStart: string }[] = [];
    for (
      let windowStart = fromDate;
      windowStart <= toDate;
      windowStart = addCalendarDays(windowStart, 1)
    ) {
      const days = await this.#fetchWindow(windowStart, windowStart, input.signal);
      waiting.push({ days, fetchedAt: this.#now().toISOString(), windowStart });
      const offset = days.map(recordOffset).find((value) => value !== undefined);
      if (offset === undefined) continue;
      for (const day of waiting.splice(0)) {
        yield this.#toBatch(day.days, day.windowStart, day.fetchedAt, offset);
      }
      earlierOffset = offset;
    }
    for (const day of waiting) {
      yield this.#toBatch(day.days, day.windowStart, day.fetchedAt, earlierOffset);
    }
  }

  async *#fetchBackfill(
    cursors: readonly SyncCursor[],
    toDate: string,
    signal?: AbortSignal,
  ): AsyncIterable<SyncBatch> {
    const backfillFrom = this.#backfillFrom;
    if (!backfillFrom) return;
    if (backfillFrom > toDate) throw new ZeppSyncError("Backfill date cannot be in the future");
    const scope = `daily:${this.#timeZone}`;
    const backfillScope = `backfill:${scope}`;
    const storedBackfill = cursors.find(
      (cursor) => cursor.endpoint === endpoint && cursor.sourceScope === backfillScope,
    );
    const startEndDate = storedBackfill
      ? addCalendarDays(parseCalendarDate(storedBackfill.value), -1)
      : toDate;
    if (startEndDate < backfillFrom) return;
    let knownOffset: number | undefined;
    const waiting: { days: ParsedDay[]; fetchedAt: string; windowStart: string }[] = [];
    for (let date = startEndDate; date >= backfillFrom; date = addCalendarDays(date, -1)) {
      let days: ParsedDay[];
      try {
        days = await this.#fetchWindow(date, date, signal);
      } catch (error) {
        if (signal?.aborted) throw error;
        for (const buffered of waiting.splice(0)) {
          yield this.#toBatch(
            buffered.days,
            buffered.windowStart,
            buffered.fetchedAt,
            knownOffset,
            backfillScope,
          );
        }
        yield this.#failedBatch(date, scope, backfillScope, knownOffset);
        throw error;
      }
      const fetchedAt = this.#now().toISOString();
      const offset = days.map(recordOffset).find((value) => value !== undefined);
      if (offset !== undefined) {
        knownOffset = offset;
        for (const buffered of waiting.splice(0)) {
          yield this.#toBatch(
            buffered.days,
            buffered.windowStart,
            buffered.fetchedAt,
            knownOffset,
            backfillScope,
          );
        }
        yield this.#toBatch(days, date, fetchedAt, knownOffset, backfillScope);
        continue;
      }
      if (knownOffset !== undefined) {
        yield this.#toBatch(days, date, fetchedAt, knownOffset, backfillScope);
        continue;
      }
      waiting.push({ days, fetchedAt, windowStart: date });
      if (waiting.length >= 14) {
        for (const buffered of waiting.splice(0)) {
          yield this.#toBatch(
            buffered.days,
            buffered.windowStart,
            buffered.fetchedAt,
            undefined,
            backfillScope,
          );
        }
      }
    }
    for (const buffered of waiting) {
      yield this.#toBatch(
        buffered.days,
        buffered.windowStart,
        buffered.fetchedAt,
        knownOffset,
        backfillScope,
      );
    }
  }

  async #fetchWindow(
    fromDate: string,
    toDate: string,
    parentSignal?: AbortSignal,
  ): Promise<ParsedDay[]> {
    const url = new URL(endpoint, this.#origin);
    url.search = new URLSearchParams({
      byteLength: "8",
      device_type: "0",
      from_date: fromDate,
      query_type: "detail",
      to_date: toDate,
      userid: this.#accountId,
    }).toString();
    const timeout = AbortSignal.timeout(35_000);
    const signal = parentSignal ? AbortSignal.any([parentSignal, timeout]) : timeout;
    const response = await awaitWithAbort(
      this.#fetch(
        new Request(url.toString(), {
          headers: {
            accept: "application/json",
            appname: "com.huami.midong",
            appplatform: "ios_phone",
            apptoken: this.#token,
            "user-agent": `zepplens/${zepplensVersion}`,
          },
          redirect: "manual",
          signal,
        }),
      ),
      signal,
    );
    if (response.status >= 300 && response.status < 400) {
      throw new ZeppSyncError("Zepp sync redirect was rejected");
    }
    if (response.status === 401 || response.status === 403) {
      throw new ZeppSyncError("Stored Zepp authentication was rejected", response.status);
    }
    if (response.status === 429)
      throw new ZeppSyncError("Zepp sync was rate limited", response.status);
    if (response.status >= 500) {
      throw new ZeppSyncError(`Zepp sync service is unavailable (HTTP ${response.status})`);
    }
    if (!response.ok) {
      throw new ZeppSyncError(`Zepp sync request failed (HTTP ${response.status})`);
    }
    const declaredLength = Number(response.headers.get("content-length") ?? 0);
    if (declaredLength > maxResponseBytes)
      throw new ZeppSyncError("Zepp sync response is too large");
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxResponseBytes) {
      throw new ZeppSyncError("Zepp sync response is too large");
    }
    return parseResponse(text, fromDate, toDate);
  }

  #failedBatch(
    date: string,
    scope: string,
    cursorScope: string,
    borrowedOffset: number | undefined,
  ): SyncBatch {
    const startAt = localMidnight(date, this.#timeZone).toISOString();
    const endAt = localMidnight(addCalendarDays(date, 1), this.#timeZone).toISOString();
    return {
      coverage: [
        ...dailyMetricKeys.map((metricKey) => ({
          endAt,
          metricKey,
          startAt,
          state: "failed" as const,
        })),
        {
          ...heartWindow(date, borrowedOffset, { endAt, startAt }),
          metricKey: "heart_rate",
          state: "failed",
        },
      ],
      coverageScope: scope,
      cursor: { endpoint, sourceScope: cursorScope, value: date },
      metrics: [],
      rawRecords: [],
      skipCursorUpdate: true,
    };
  }

  #toBatch(
    days: ParsedDay[],
    cursorValue: string,
    fetchedAt: string,
    borrowedOffset: number | undefined,
    cursorScope = `daily:${this.#timeZone}`,
  ): SyncBatch {
    const scope = `daily:${this.#timeZone}`;
    const rawRecords: RawHealthRecord[] = [];
    const metrics: MetricObservation[] = [];
    const coverage: SyncBatch["coverage"] = [];
    if (days.length === 0) {
      const startAt = localMidnight(cursorValue, this.#timeZone).toISOString();
      const endAt = localMidnight(addCalendarDays(cursorValue, 1), this.#timeZone).toISOString();
      coverage.push(
        ...dailyMetricKeys.map((metricKey) => ({
          endAt,
          metricKey,
          startAt,
          state: "fetched_empty" as const,
        })),
        {
          ...heartWindow(cursorValue, borrowedOffset, { endAt, startAt }),
          metricKey: "heart_rate",
          state: "fetched_empty",
        },
      );
    }
    for (const day of days) {
      const rawRecordIndex = rawRecords.length;
      rawRecords.push({
        endpoint,
        fetchedAt,
        observedEnd: localMidnight(addCalendarDays(day.date, 1), this.#timeZone).toISOString(),
        observedStart: localMidnight(day.date, this.#timeZone).toISOString(),
        payloadJson: JSON.stringify(day.raw),
        sourceRecordKey: day.date,
        sourceScope: scope,
      });
      const dayMetrics = normalizeSummary(day.date, day.summary, this.#timeZone, rawRecordIndex);
      const heartMetrics = normalizeBandHeart(day, rawRecordIndex);
      dayMetrics.push(...heartMetrics);
      metrics.push(...dayMetrics);
      const observedKeys = new Set(
        dayMetrics
          .filter(({ value }) => value.state === "observed")
          .map(({ metricKey }) => metricKey),
      );
      const startAt = localMidnight(day.date, this.#timeZone).toISOString();
      const endAt = localMidnight(addCalendarDays(day.date, 1), this.#timeZone).toISOString();
      coverage.push(
        ...dailyMetricKeys.map((metricKey) => ({
          endAt,
          metricKey,
          startAt,
          state: observedKeys.has(metricKey)
            ? ("fetched_present" as const)
            : ("fetched_empty" as const),
        })),
      );
      coverage.push({
        ...heartWindow(day.date, recordOffset(day) ?? borrowedOffset, { endAt, startAt }),
        metricKey: "heart_rate",
        state: heartMetrics.length ? "fetched_present" : "fetched_empty",
      });
    }
    return {
      coverage,
      ...(cursorScope === scope ? {} : { coverageScope: scope }),
      cursor: { endpoint, sourceScope: cursorScope, value: cursorValue },
      metrics,
      rawRecords,
    };
  }
}

interface ParsedDay {
  date: string;
  raw: Record<string, unknown>;
  summary: Record<string, unknown>;
}

// Wire-format interpretation adapted from ZeppBridge; see THIRD_PARTY_NOTICES.md.
function normalizeBandHeart(day: ParsedDay, rawRecordIndex: number): MetricObservation[] {
  if (day.raw.data_hr === undefined || day.raw.data_hr === "") return [];
  if (typeof day.raw.data_hr !== "string")
    throw new ZeppSyncError("Invalid band heart-rate encoding");
  let bytes: string;
  try {
    bytes = atob(day.raw.data_hr);
  } catch {
    throw new ZeppSyncError("Invalid band heart-rate encoding");
  }
  const offset = recordOffset(day);
  if (offset === undefined || bytes.length !== 1440) {
    throw new ZeppSyncError("Unrecognized band heart-rate day or timezone");
  }
  const start = Date.parse(`${day.date}T00:00:00Z`) - offset * 1000;
  const result: MetricObservation[] = [];
  for (let minute = 0; minute < bytes.length; minute++) {
    const value = bytes.charCodeAt(minute);
    // The byte stream also contains non-measurement markers. Keep those as gaps.
    if (value < 20 || value > 240) continue;
    result.push({
      metricKey: "heart_rate",
      observedAt: new Date(start + minute * 60000).toISOString(),
      unit: "bpm",
      value: { state: "observed", value },
      rawRecordIndex,
    });
  }
  return result;
}

/** The record's own UTC offset in seconds (`summary.tz`), or undefined when it is unusable. */
function recordOffset(day: ParsedDay): number | undefined {
  const offset = Number(day.summary.tz);
  return day.summary.tz === undefined || !Number.isInteger(offset) || Math.abs(offset) > 50400
    ? undefined
    : offset;
}

/**
 * The heart-rate coverage window for one source day: the source-local day at `offset` when an
 * offset is known, otherwise the sync time zone's day (the calendar day that was requested).
 */
function heartWindow(
  date: string,
  offset: number | undefined,
  syncDay: { endAt: string; startAt: string },
): { endAt: string; startAt: string } {
  if (offset === undefined) return syncDay;
  const start = Date.parse(`${date}T00:00:00Z`) - offset * 1000;
  return {
    endAt: new Date(start + 86400000).toISOString(),
    startAt: new Date(start).toISOString(),
  };
}

function parseResponse(text: string, fromDate: string, toDate: string): ParsedDay[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ZeppSyncError("Zepp sync response was not valid JSON");
  }
  if (!isRecord(value) || !Array.isArray(value.data)) {
    throw new ZeppSyncError("Zepp sync response shape was not recognized");
  }
  const days = value.data.map((item) => {
    if (!isRecord(item) || typeof item.date_time !== "string" || typeof item.summary !== "string") {
      throw new ZeppSyncError("Zepp daily summary shape was not recognized");
    }
    parseCalendarDate(item.date_time);
    return { date: item.date_time, raw: item, summary: decodeSummary(item.summary) };
  });
  const dates = days.map(({ date }) => date);
  if (new Set(dates).size !== dates.length) {
    throw new ZeppSyncError("Zepp sync response contains duplicate dates");
  }
  if (dates.some((date) => date < fromDate || date > toDate)) {
    throw new ZeppSyncError("Zepp sync response contains an out-of-range date");
  }
  const expectedDates = calendarDates(fromDate, toDate);
  if (dates.length === 0 && expectedDates.length === 1) return [];
  if (
    dates.length !== expectedDates.length ||
    expectedDates.some((date) => !dates.includes(date))
  ) {
    throw new ZeppSyncError("Zepp sync response is incomplete");
  }
  return days.sort((left, right) => left.date.localeCompare(right.date));
}

function decodeSummary(value: string): Record<string, unknown> {
  try {
    const json = value.trimStart().startsWith("{")
      ? value
      : new TextDecoder().decode(
          Uint8Array.from(atob(value), (character) => character.charCodeAt(0)),
        );
    const decoded: unknown = JSON.parse(json);
    if (!isRecord(decoded)) throw new Error();
    return decoded;
  } catch {
    throw new ZeppSyncError("Zepp daily summary could not be decoded");
  }
}

function normalizeSummary(
  date: string,
  summary: Record<string, unknown>,
  timeZone: string,
  rawRecordIndex: number,
): MetricObservation[] {
  const metrics: MetricObservation[] = [];
  const dailyAt = localMidnight(date, timeZone).toISOString();
  const push = (metricKey: DailyMetricKey, value: ObservedValue<number>, unit: string) =>
    metrics.push({ metricKey, observedAt: dailyAt, rawRecordIndex, unit, value });
  const steps = summaryBlock(summary.stp);
  push("steps", steps("ttl"), "count");
  push("distance_meters", steps("dis"), "m");
  push("active_calories_kcal", steps("cal"), "kcal");
  const sleep = summaryBlock(summary.slp);
  const deep = sleep("dp");
  const light = sleep("lt");
  push("sleep_deep_minutes", deep, "min");
  push("sleep_light_minutes", light, "min");
  push("sleep_awake_minutes", sleep("wk"), "min");
  push("sleep_total_minutes", sleepTotal(deep, light), "min");
  return metrics;
}

/**
 * Reads non-negative numbers from one summary block. A block or field Zepp left out (absent or
 * null) is `not_provided`; anything else that is not a finite non-negative number is a
 * `source_gap`, and the invalid value itself is never stored.
 */
function summaryBlock(block: unknown): (field: string) => ObservedValue<number> {
  if (block === undefined || block === null) return () => missing("not_provided");
  if (!isRecord(block)) return () => missing("source_gap");
  return (field) => {
    const value = block[field];
    if (value === undefined || value === null) return missing("not_provided");
    const number = nonNegativeNumber(value);
    return number === undefined ? missing("source_gap") : observed(number);
  };
}

function sleepTotal(
  deep: ObservedValue<number>,
  light: ObservedValue<number>,
): ObservedValue<number> {
  if (deep.state === "observed" && light.state === "observed") {
    return observed(deep.value + light.value);
  }
  return [deep, light].some((part) => part.state === "missing" && part.reason === "source_gap")
    ? missing("source_gap")
    : missing("not_provided");
}

function calendarDates(fromDate: string, toDate: string): string[] {
  const dates: string[] = [];
  for (let date = fromDate; date <= toDate; date = addCalendarDays(date, 1)) dates.push(date);
  return dates;
}

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function localDate(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone,
    year: "numeric",
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function localMidnight(calendarDate: string, timeZone: string): Date {
  const { day, month, year } = parseCalendarDate(calendarDate);
  const target = Date.UTC(year, month - 1, day);
  let guess = target;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const parts = new Intl.DateTimeFormat("en-US", {
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
      minute: "2-digit",
      month: "2-digit",
      second: "2-digit",
      timeZone,
      year: "numeric",
    }).formatToParts(new Date(guess));
    const number = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((item) => item.type === type)?.value);
    const represented = Date.UTC(
      number("year"),
      number("month") - 1,
      number("day"),
      number("hour"),
      number("minute"),
      number("second"),
    );
    guess -= represented - target;
  }
  return new Date(guess);
}

function addCalendarDays(
  value: string | { day: number; month: number; year: number },
  days: number,
): string {
  const parsed = typeof value === "string" ? parseCalendarDate(value) : value;
  const date = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day + days));
  return date.toISOString().slice(0, 10);
}

function parseCalendarDate(value: string): { day: number; month: number; year: number } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new ZeppSyncError("Sync cursor date is invalid");
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year ?? 0, (month ?? 0) - 1, day));
  if (date.toISOString().slice(0, 10) !== value)
    throw new ZeppSyncError("Sync cursor date is invalid");
  return { day: day ?? 0, month: month ?? 0, year: year ?? 0 };
}

function validateTimeZone(value: string): void {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
  } catch {
    throw new ZeppSyncError("System time zone is invalid");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
