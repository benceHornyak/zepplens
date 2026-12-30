import type {
  MetricObservation,
  SyncBatch,
  SyncCursor,
  SyncDataSource,
} from "@zepplens/application";
import type { Workout } from "@zepplens/contracts";
import {
  number,
  record,
  type SourceOptions,
  type ZeppCredentials,
  ZeppJsonClient,
} from "./zepp-json-client";
import { ZeppSyncError } from "./zepp-sync-error";

const day = 86400000;
type Field = {
  key: string;
  field?: string;
  /** Ordered alias keys when an endpoint splits or renames one measurement (e.g. VO2_MAX). */
  fields?: readonly string[];
  /** Treat 0 as an unmeasured sentinel rather than an observed value (e.g. VO2_MAX walking=0). */
  zeroAsMissing?: boolean;
  unit: string;
};
type StreamSpec = {
  name: string;
  statistic?: string;
  event?: string;
  sub?: string;
  fields: readonly Field[];
};
const streams: readonly StreamSpec[] = [
  {
    name: "training",
    statistic: "SPORT_LOAD",
    fields: [{ key: "training_load", field: "currnetDayTrainLoad", unit: "score" }],
  },
  {
    name: "vo2",
    statistic: "VO2_MAX",
    fields: [
      {
        key: "vo2_max",
        field: "vo2Max",
        // Live Zepp VO2_MAX payloads report vo2_max_run and vo2_max_walking (0 when unmeasured).
        fields: ["vo2Max", "vo2_max_run", "vo2_max_walking"],
        zeroAsMissing: true,
        unit: "ml/kg/min",
      },
    ],
  },
  {
    name: "readiness",
    event: "readiness",
    sub: "watch_score",
    fields: [
      { key: "readiness_score", field: "rdnsScore", unit: "score" },
      { key: "resting_heart_rate", field: "sleepRHR", unit: "bpm" },
      { key: "hrv_ms", field: "sleepHRV", unit: "ms" },
    ],
  },
  {
    name: "weight",
    event: "weight",
    sub: "summary",
    fields: [{ key: "body_weight_kg", field: "weight", unit: "kg" }],
  },
  {
    name: "charge",
    event: "Charge",
    sub: "real_data",
    fields: [
      { key: "recovery_time_hours", field: "recoveryTime", unit: "h" },
      { key: "body_charge", unit: "score" },
    ],
  },
];

const defaultBackfillChunkDays = 90;

export interface ExtendedSourceOptions extends SourceOptions {
  /** Inclusive UTC start date (`YYYY-MM-DD`) for chunked backward backfill; leaves forward cursors untouched. */
  backfillFrom?: string | undefined;
  /** Chunk size in days when backfilling (defaults to 90). */
  backfillChunkDays?: number | undefined;
  /** Fetch the extended metric streams (`training`, `vo2`, `readiness`, `weight`, `charge`). Default true. */
  includeMetrics?: boolean | undefined;
  /** Fetch workouts and workout detail summaries. Default true. */
  includeWorkouts?: boolean | undefined;
}

export class ZeppExtendedSource implements SyncDataSource {
  readonly #backfillChunkDays: number;
  readonly #backfillFrom: string | undefined;
  readonly #client: ZeppJsonClient;
  readonly #includeMetrics: boolean;
  readonly #includeWorkouts: boolean;
  readonly #now: () => Date;
  constructor(
    private readonly credentials: ZeppCredentials,
    options: ExtendedSourceOptions = {},
  ) {
    this.#client = new ZeppJsonClient(credentials, options.fetch, options.pacer);
    this.#now = options.now ?? (() => new Date());
    this.#includeMetrics = options.includeMetrics ?? true;
    this.#includeWorkouts = options.includeWorkouts ?? true;
    this.#backfillChunkDays = options.backfillChunkDays ?? defaultBackfillChunkDays;
    if (
      !Number.isSafeInteger(this.#backfillChunkDays) ||
      this.#backfillChunkDays < 1 ||
      this.#backfillChunkDays > 365
    ) {
      throw new ZeppSyncError("Backfill chunk size is invalid");
    }
    if (options.backfillFrom !== undefined) {
      dayTimestamp(options.backfillFrom);
      this.#backfillFrom = options.backfillFrom;
    }
  }
  async *fetch(input: {
    cursors: readonly SyncCursor[];
    signal?: AbortSignal;
  }): AsyncIterable<SyncBatch> {
    const end = this.#now().getTime();
    if (this.#backfillFrom !== undefined) {
      yield* this.#fetchBackfill(input.cursors, end, input.signal);
      return;
    }
    if (this.#includeMetrics) {
      for (const stream of streams) {
        const scope = `extended:${stream.name}`;
        const start = rangeStart(input.cursors, scope, end);
        yield await this.#fetchMetricRange(stream, scope, scope, start, end, false, input.signal);
      }
    }
    if (this.#includeWorkouts) {
      const scope = "extended:workouts:detail-v1";
      const start = rangeStart(input.cursors, scope, end);
      yield await this.#workoutsRange(scope, scope, start, end, false, input.signal);
    }
  }
  async *#fetchBackfill(
    cursors: readonly SyncCursor[],
    end: number,
    signal?: AbortSignal,
  ): AsyncIterable<SyncBatch> {
    const targetStart = dayTimestamp(this.#backfillFrom);
    if (targetStart > end) throw new ZeppSyncError("Backfill date cannot be in the future");
    const defaultEnd = Math.floor(end / 1000) * 1000;
    const chunkMs = this.#backfillChunkDays * day;
    if (this.#includeMetrics) {
      for (const stream of streams) {
        const scope = `extended:${stream.name}`;
        const backfillScope = `backfill:${scope}`;
        const endpoint = stream.statistic
          ? `/v2/watch/users/{account}/WatchSportStatistics/${stream.statistic}`
          : "/v2/users/me/events";
        let chunkEnd = backfillEnd(cursors, backfillScope, defaultEnd);
        while (chunkEnd > targetStart) {
          const chunkStart = Math.max(targetStart, chunkEnd - chunkMs);
          try {
            yield await this.#fetchMetricRange(
              stream,
              scope,
              backfillScope,
              chunkStart,
              chunkEnd,
              true,
              signal,
            );
          } catch (error) {
            if (signal?.aborted) throw error;
            yield this.#failedBatch(
              endpoint,
              scope,
              backfillScope,
              chunkStart,
              chunkEnd,
              stream.fields,
            );
            throw error;
          }
          chunkEnd = chunkStart;
        }
      }
    }
    if (this.#includeWorkouts) {
      const scope = "extended:workouts:detail-v1";
      const backfillScope = `backfill:${scope}`;
      let chunkEnd = backfillEnd(cursors, backfillScope, defaultEnd);
      while (chunkEnd > targetStart) {
        const chunkStart = Math.max(targetStart, chunkEnd - chunkMs);
        try {
          yield await this.#workoutsRange(scope, backfillScope, chunkStart, chunkEnd, true, signal);
        } catch (error) {
          if (signal?.aborted) throw error;
          yield this.#failedBatch(
            "/v1/sport/run/history.json",
            scope,
            backfillScope,
            chunkStart,
            chunkEnd,
            [{ key: "workouts", unit: "unknown" }],
          );
          throw error;
        }
        chunkEnd = chunkStart;
      }
    }
  }
  async #fetchMetricRange(
    stream: StreamSpec,
    scope: string,
    cursorScope: string,
    start: number,
    end: number,
    backfill: boolean,
    signal?: AbortSignal,
  ): Promise<SyncBatch> {
    const path = stream.statistic
      ? `/v2/watch/users/${this.credentials.accountId}/WatchSportStatistics/${stream.statistic}`
      : "/v2/users/me/events";
    const metrics: MetricObservation[] = [];
    let sawBodyCharge = false;
    let sawRecoveryTime = false;
    const available = await this.#collectMetricPages(
      path,
      stream,
      start,
      end,
      (rows) => {
        for (const row of rows) {
          const timestamp = stream.statistic ? dayTimestamp(row.dayId) : epoch(row.timestamp);
          if (timestamp < start - day || timestamp > end)
            throw new ZeppSyncError("Out-of-range metric timestamp");
          let value = stream.statistic ? row : row.value;
          if (typeof value === "string") {
            try {
              value = JSON.parse(value);
            } catch {
              throw new ZeppSyncError("Metric value shape is invalid");
            }
          }
          if (!record(value)) throw new ZeppSyncError("Metric value shape is invalid");
          let recognized = false;
          for (const field of stream.fields) {
            const candidates = field.fields ?? (field.field ? [field.field] : []);
            let chosen: number | undefined;
            for (const name of candidates) {
              if (value[name] === undefined) continue;
              const v = number(value[name]);
              if (v === undefined || v < 0) throw new ZeppSyncError("Metric value is invalid");
              recognized = true;
              if (chosen === undefined && (!field.zeroAsMissing || v > 0)) chosen = v;
            }
            if (chosen === undefined) continue;
            // Unverified units must not be inferred from a field name.
            if (stream.name === "weight" && value.unit !== "kg")
              throw new ZeppSyncError("Body-weight unit is unverified");
            if (stream.name === "charge" && value.unit !== "h")
              throw new ZeppSyncError("Recovery-time unit is unverified");
            if (stream.name === "charge" && field.key === "recovery_time_hours")
              sawRecoveryTime = true;
            metrics.push({
              metricKey: field.key,
              observedAt: new Date(timestamp).toISOString(),
              unit: field.unit,
              value: { state: "observed", value: chosen },
              rawRecordIndex: 0,
            });
          }
          if (stream.name === "charge" && value.samples !== undefined) {
            sawBodyCharge = true;
            recognized = true;
            parseBodyChargeSamples(value, start, end, metrics);
          }
          if (!recognized)
            throw new ZeppSyncError("Metric response shape has no recognized measurements");
        }
      },
      signal,
    );
    const unsupportedFields = new Set<string>();
    if (!available) {
      for (const field of stream.fields) unsupportedFields.add(field.key);
    } else if (stream.name === "charge") {
      if (sawBodyCharge && !sawRecoveryTime) unsupportedFields.add("recovery_time_hours");
      if (sawRecoveryTime && !sawBodyCharge) unsupportedFields.add("body_charge");
    }
    return this.#batch(
      path.replace(this.credentials.accountId, "{account}"),
      scope,
      cursorScope,
      start,
      end,
      stream.fields,
      unsupportedFields,
      metrics,
      backfill,
    );
  }
  async #collectMetricPages(
    path: string,
    stream: (typeof streams)[number],
    start: number,
    end: number,
    onRows: (rows: Record<string, unknown>[]) => void,
    signal?: AbortSignal,
    depth = 0,
  ): Promise<boolean> {
    const limit = stream.statistic ? 900 : 2000;
    const startDay = new Date(start).toISOString().slice(0, 10);
    const endDay = new Date(end).toISOString().slice(0, 10);
    const params: Record<string, string> = stream.statistic
      ? {
          startDay,
          endDay,
          limit: String(limit),
          isReverse: "false",
        }
      : {
          eventType: stream.event ?? "",
          subType: stream.sub ?? "",
          from: String(start),
          to: String(end),
          limit: String(limit),
          reverse: "0",
        };
    const splitPoint = (): number | undefined => {
      if (depth >= 16) return undefined;
      if (stream.statistic) {
        if (startDay >= endDay) return undefined;
        const startMidnight = dayTimestamp(startDay);
        const spanDays = Math.round((dayTimestamp(endDay) - startMidnight) / day);
        return startMidnight + Math.ceil(spanDays / 2) * day;
      }
      if (end - start <= day) return undefined;
      const dayMid = Math.floor((start + end) / 2 / day) * day;
      return dayMid > start ? dayMid : start + day;
    };
    const bisect = async (middle: number): Promise<boolean> => {
      const left = await this.#collectMetricPages(
        path,
        stream,
        start,
        middle - 1,
        onRows,
        signal,
        depth + 1,
      );
      const right = await this.#collectMetricPages(
        path,
        stream,
        middle,
        end,
        onRows,
        signal,
        depth + 1,
      );
      if (!left || !right) throw new ZeppSyncError("Metric availability changed during pagination");
      return true;
    };
    let payload: Record<string, unknown> | null;
    try {
      payload = await this.#client.get(path, params, signal);
    } catch (error) {
      // Multi-day event/statistic windows (such as 90-day Body Charge backfill chunks) can
      // exceed the per-response size cap; bisect across smaller windows before failing closed.
      if (error instanceof ZeppSyncError && error.code === "response_too_large") {
        const middle = splitPoint();
        if (middle !== undefined) return await bisect(middle);
      }
      throw error;
    }
    if (!payload) return false;
    if (!Array.isArray(payload.items) || !payload.items.every(record))
      throw new ZeppSyncError("Metric response shape is invalid");
    if (payload.items.length >= limit || (number(payload.next) ?? 0) > 0) {
      const middle = splitPoint();
      if (middle === undefined)
        throw new ZeppSyncError("Metric pagination limit reached without complete coverage");
      return await bisect(middle);
    }
    // Normalize each completed page immediately so large raw payloads are not retained across splits.
    onRows(payload.items);
    return true;
  }
  #batch(
    endpoint: string,
    scope: string,
    cursorScope: string,
    start: number,
    end: number,
    fields: readonly { key: string; unit: string }[],
    unsupportedFields: ReadonlySet<string>,
    metrics: MetricObservation[],
    backfill: boolean,
  ): SyncBatch {
    const startAt = new Date(start).toISOString(),
      endAt = new Date(end).toISOString();
    const allUnsupported = fields.every(({ key }) => unsupportedFields.has(key));
    const unsupportedMarkers: MetricObservation[] = fields
      .filter(({ key }) => unsupportedFields.has(key))
      .map(({ key, unit }) => ({
        metricKey: key,
        observedAt: startAt,
        // The declared unit keeps the marker on the same identity as a later observed point.
        unit,
        value: { state: "missing", reason: "unsupported" },
      }));
    return {
      ...(cursorScope === scope ? {} : { coverageScope: scope }),
      cursor: { endpoint, sourceScope: cursorScope, value: backfill ? startAt : endAt },
      metrics: allUnsupported ? unsupportedMarkers : [...metrics, ...unsupportedMarkers],
      rawRecords: allUnsupported
        ? []
        : [
            {
              endpoint,
              sourceScope: scope,
              sourceRecordKey: startAt,
              observedStart: startAt,
              observedEnd: endAt,
              fetchedAt: this.#now().toISOString(),
              payloadJson: JSON.stringify({
                measurements: metrics.map(({ rawRecordIndex, ...m }) => m),
              }),
            },
          ],
      coverage: fields.map(({ key: metricKey }) => ({
        metricKey,
        startAt,
        endAt,
        state: unsupportedFields.has(metricKey)
          ? "not_fetched"
          : metrics.some((m) => m.metricKey === metricKey)
            ? "fetched_present"
            : "fetched_empty",
      })),
    };
  }
  #failedBatch(
    endpoint: string,
    scope: string,
    cursorScope: string,
    start: number,
    end: number,
    fields: readonly { key: string; unit: string }[],
  ): SyncBatch {
    const startAt = new Date(start).toISOString(),
      endAt = new Date(end).toISOString();
    return {
      coverageScope: scope,
      cursor: { endpoint, sourceScope: cursorScope, value: startAt },
      metrics: [],
      rawRecords: [],
      skipCursorUpdate: true,
      coverage: fields.map(({ key: metricKey }) => ({
        metricKey,
        startAt,
        endAt,
        state: "failed",
      })),
    };
  }
  async #workoutsRange(
    scope: string,
    cursorScope: string,
    start: number,
    end: number,
    backfill: boolean,
    signal?: AbortSignal,
  ): Promise<SyncBatch> {
    const path = "/v1/sport/run/history.json";
    let stop = Math.floor(end / 1000);
    const seen = new Set<string>();
    const workouts: NonNullable<SyncBatch["workouts"]> = [];
    let unsupported = false,
      finished = false;
    for (let page = 0; page < 100; page++) {
      const payload = await this.#client.get(
        path,
        {
          userid: this.credentials.accountId,
          startTrackId: String(Math.floor(start / 1000)),
          stopTrackId: String(stop),
          need_sub_data: "1",
          type: "",
        },
        signal,
      );
      if (!payload) {
        unsupported = true;
        finished = true;
        break;
      }
      if (!record(payload.data) || !Array.isArray(payload.data.summary))
        throw new ZeppSyncError("Workout response shape is invalid");
      for (const row of payload.data.summary) {
        if (!record(row)) throw new ZeppSyncError("Workout response shape is invalid");
        const track = String(row.trackid),
          source = String(row.source);
        if (!/^\d{1,20}$/.test(track) || !/^[\w.-]{1,64}$/.test(source))
          throw new ZeppSyncError("Invalid workout identity");
        const id = new Bun.CryptoHasher("sha256").update(`${source}:${track}`).digest("hex");
        if (seen.has(id)) continue;
        seen.add(id);
        const started = epoch(track),
          duration = requiredNumber(row.run_time),
          ended = epoch(row.end_time);
        if (started < start || started > end || ended < started || duration < 0)
          throw new ZeppSyncError("Invalid workout time range");
        const detail = await this.#client.get(
          "/v1/sport/run/detail.json",
          { trackid: track, source },
          signal,
        );
        if (
          detail &&
          (!record(detail.data) ||
            String(detail.data.trackid) !== track ||
            detail.data.source !== source)
        )
          throw new ZeppSyncError("Workout detail identity mismatch");
        const w: Workout = {
          id,
          startedAt: new Date(started).toISOString(),
          endedAt: new Date(ended).toISOString(),
          sport: String(row.type),
          durationSeconds: duration,
          distanceMeters: optionalNumber(row.dis),
          caloriesKcal: optionalNumber(row.calorie),
          averageHeartRate: optionalNumber(row.avg_heart_rate),
          maximumHeartRate: optionalNumber(row.max_heart_rate),
          ascentMeters: optionalNumber(row.altitude_ascend),
          descentMeters: optionalNumber(row.altitude_descend),
          detailState: detail ? "fetched" : "unsupported",
          detailHeartRate:
            detail && record(detail.data)
              ? decodeWorkoutHeartSummary(detail.data.heart_rate)
              : null,
        };
        workouts.push({ ...w, rawRecordIndex: 0 });
      }
      const next = number(payload.data.next);
      if (next === undefined || next <= 0) {
        finished = true;
        break;
      }
      if (!Number.isInteger(next) || next >= stop || next < Math.floor(start / 1000))
        throw new ZeppSyncError("Workout pagination did not advance");
      stop = next;
    }
    if (!finished) throw new ZeppSyncError("Workout pagination limit exceeded");
    // Workouts are records, not a measured quantity, so their marker has no declared unit.
    const batch = this.#batch(
      path,
      scope,
      cursorScope,
      start,
      end,
      [{ key: "workouts", unit: "unknown" }],
      new Set(unsupported ? ["workouts"] : []),
      [],
      backfill,
    );
    batch.workouts = workouts;
    if (batch.rawRecords[0])
      batch.rawRecords[0].payloadJson = JSON.stringify({
        workouts: workouts.map(({ rawRecordIndex, ...w }) => w),
      });
    if (workouts.length && batch.coverage[0]) batch.coverage[0].state = "fetched_present";
    return batch;
  }
}
function rangeStart(cursors: readonly SyncCursor[], scope: string, end: number): number {
  const cursor = cursors.find((c) => c.sourceScope === scope);
  const time = cursor ? Date.parse(cursor.value) : end - 23 * day;
  if (!Number.isFinite(time) || time > end) throw new ZeppSyncError("Invalid stream cursor");
  return Math.floor((time - 7 * day) / day) * day;
}
function backfillEnd(cursors: readonly SyncCursor[], scope: string, defaultEnd: number): number {
  const cursor = cursors.find((c) => c.sourceScope === scope);
  if (!cursor) return defaultEnd;
  const time = Date.parse(cursor.value);
  if (!Number.isFinite(time) || time > defaultEnd + day)
    throw new ZeppSyncError("Invalid stream cursor");
  return Math.min(time, defaultEnd);
}

// Body Charge (`Charge/real_data`) emits per-minute samples offset in milliseconds from
// `startTime`; `total === 255` is Zepp's uncomputed sentinel (including pre-pairing
// app-generated curves) and is omitted rather than stored as an observation.
function parseBodyChargeSamples(
  value: Record<string, unknown>,
  rangeStart: number,
  rangeEnd: number,
  metrics: MetricObservation[],
): void {
  const samples = value.samples;
  if (!Array.isArray(samples) || samples.length > 2000)
    throw new ZeppSyncError("Metric value shape is invalid");
  const startTime = epoch(value.startTime);
  if (startTime < rangeStart - day || startTime > rangeEnd)
    throw new ZeppSyncError("Out-of-range metric timestamp");
  for (const sample of samples) {
    if (!record(sample)) throw new ZeppSyncError("Metric value shape is invalid");
    const offset = number(sample.s);
    if (
      offset === undefined ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset >= 25 * 3_600_000
    )
      throw new ZeppSyncError("Metric value is invalid");
    if (sample.total === undefined || sample.total === null) continue;
    const total = number(sample.total);
    if (total === 255) continue;
    if (total === undefined || total < 0 || total > 100)
      throw new ZeppSyncError("Metric value is invalid");
    const sampleAt = startTime + offset;
    if (sampleAt < rangeStart - day || sampleAt > rangeEnd + day)
      throw new ZeppSyncError("Out-of-range metric timestamp");
    metrics.push({
      metricKey: "body_charge",
      observedAt: new Date(sampleAt).toISOString(),
      unit: "score",
      value: { state: "observed", value: total },
      rawRecordIndex: 0,
    });
  }
}

// Delta-value wire semantics researched from ZeppBridge. No time interpolation or routes.
function decodeWorkoutHeartSummary(value: unknown): Workout["detailHeartRate"] {
  if (value === undefined || value === "") return null;
  if (typeof value !== "string" || value.length > 2_000_000)
    throw new ZeppSyncError("Workout heart detail is invalid");
  let bpm = 0,
    encodedPoints = 0,
    minimumBpm = Infinity,
    maximumBpm = -Infinity;
  const parts = value.split(";").filter((part) => part !== "");
  if (parts.length > 100000) throw new ZeppSyncError("Workout heart detail exceeds bounds");
  for (const part of parts) {
    const pair = /^(-?\d*),(-?\d+)$/.exec(part);
    if (!pair) throw new ZeppSyncError("Workout heart detail format is unrecognized");
    const delta = Number(pair[2]);
    if (!Number.isSafeInteger(delta) || !Number.isSafeInteger(bpm + delta))
      throw new ZeppSyncError("Workout heart detail is invalid");
    bpm += delta;
    if (bpm < 20 || bpm > 240) continue;
    encodedPoints++;
    minimumBpm = Math.min(minimumBpm, bpm);
    maximumBpm = Math.max(maximumBpm, bpm);
  }
  return encodedPoints ? { encodedPoints, minimumBpm, maximumBpm } : null;
}
function requiredNumber(value: unknown): number {
  const n = number(value);
  if (n === undefined) throw new ZeppSyncError("Required numeric field is invalid");
  return n;
}
function optionalNumber(value: unknown): number | null {
  if (value === undefined || value === "") return null;
  const n = requiredNumber(value);
  return n < 0 ? null : n;
}
function epoch(value: unknown): number {
  const n = requiredNumber(value);
  const ms = n < 1e11 ? n * 1000 : n;
  if (!Number.isFinite(ms) || ms < 0 || ms > 8640000000000000)
    throw new ZeppSyncError("Invalid timestamp");
  return ms;
}
function dayTimestamp(value: unknown): number {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new ZeppSyncError("Invalid statistic date");
  const n = Date.parse(`${value}T00:00:00Z`);
  if (new Date(n).toISOString().slice(0, 10) !== value)
    throw new ZeppSyncError("Invalid statistic date");
  return n;
}
