import type { Database } from "bun:sqlite";
import type {
  CoverageEvidence,
  CoverageQuery,
  HealthCoverageReadModel,
  HealthReadModel,
  HealthStatus,
  MetricObservation,
  MetricSeriesQuery,
} from "@zepplens/application";
import {
  validateMetricSeriesQuery,
  type Workout,
  type WorkoutPage,
  type WorkoutQuery,
  workoutQuerySchema,
  workoutSchema,
} from "@zepplens/contracts";
import type { MissingReason } from "@zepplens/domain";

interface MetricRow {
  metricKey: string;
  missingReason: MissingReason | null;
  observedAt: string;
  state: "observed" | "missing";
  unit: string;
  valueReal: number | null;
  valueText: string | null;
}

interface CoverageRow {
  endAt: string;
  metricKey: string;
  sourceScope: string;
  startAt: string;
  state: CoverageEvidence["state"];
}

export class SqliteHealthQuery implements HealthReadModel, HealthCoverageReadModel {
  constructor(private readonly database: Database) {}

  // Include failed attempts so a failed oldest or latest batch still reads as a gap.
  workoutBounds() {
    const row = this.database
      .query<{ startAt: string | null; endAt: string | null }, []>(
        `SELECT MIN(start_at) AS startAt, MAX(end_at) AS endAt FROM (
         SELECT start_at, end_at FROM coverage_intervals WHERE metric_key='workouts'
         UNION ALL SELECT MIN(started_at), MAX(started_at) FROM workouts
       )`,
      )
      .get();
    return row?.startAt && row.endAt ? { startAt: row.startAt, endAt: row.endAt } : undefined;
  }

  workouts(input: WorkoutQuery): WorkoutPage {
    workoutQuerySchema.parse(input);
    const offset = input.offset ?? 0;
    if (
      input.limit > 100 ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > 100000 ||
      Date.parse(input.endAt) - Date.parse(input.startAt) > 366 * 86400000
    )
      throw new Error("Invalid workout query bounds");
    const rows = this.database
      .query<{ payload: string }, [string, string, number, number]>(
        `SELECT payload_json AS payload FROM workouts WHERE started_at>=? AND started_at<? ORDER BY started_at DESC,id DESC LIMIT ? OFFSET ?`,
      )
      .all(input.startAt, input.endAt, input.limit + 1, offset);
    const items = rows
      .slice(0, input.limit)
      .map((row) => workoutSchema.parse(JSON.parse(row.payload)));
    const fetchedUntil = this.#workoutsFetchedUntil(input.startAt, input.endAt);
    return {
      fetchedUntil,
      items,
      nextOffset: rows.length > input.limit ? offset + input.limit : null,
      state: items.length
        ? "fetched_present"
        : fetchedUntil === null
          ? "not_fetched"
          : fetchedUntil === input.endAt
            ? "fetched_empty"
            : "partially_fetched",
    };
  }

  // The end of the gap-free union of successful workout fetches starting at startAt, capped
  // at endAt; null when no fetch covers startAt. Time after the latest fetch and any hole
  // before it are equally unknown, so coverage stops at the first of either.
  #workoutsFetchedUntil(startAt: string, endAt: string): string | null {
    const start = Date.parse(startAt);
    const end = Date.parse(endAt);
    let covered = start;
    const intervals = this.database
      .query<{ endAt: string; startAt: string }, [string, string]>(
        `SELECT start_at AS startAt, end_at AS endAt FROM coverage_intervals
         WHERE metric_key='workouts' AND state IN ('fetched_present','fetched_empty')
           AND end_at>? AND start_at<? ORDER BY start_at`,
      )
      .all(startAt, endAt);
    for (const interval of intervals) {
      if (Date.parse(interval.startAt) > covered) break;
      covered = Math.max(covered, Date.parse(interval.endAt));
      if (covered >= end) return endAt;
    }
    return covered > start ? new Date(covered).toISOString() : null;
  }

  workout(id: string): Workout | null {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Invalid workout identifier");
    const row = this.database
      .query<{ payload: string }, [string]>(
        "SELECT payload_json AS payload FROM workouts WHERE id=?",
      )
      .get(id);
    return row ? workoutSchema.parse(JSON.parse(row.payload)) : null;
  }

  status(): HealthStatus {
    const lastSync = this.database
      .query<{ completedAt: string | null; startedAt: string; status: string }, []>(
        `SELECT started_at AS startedAt, completed_at AS completedAt, status
         FROM sync_runs ORDER BY started_at DESC LIMIT 1`,
      )
      .get();
    return {
      counts: {
        coverage: countRows(this.database, "coverage_intervals"),
        metrics: countRows(this.database, "metric_points"),
        rawRecords: countRows(this.database, "raw_records"),
      },
      lastSync: lastSync ?? null,
    };
  }

  /**
   * `asc` (default) keeps the earliest-starting `limit` intervals; `desc` keeps the latest-ending
   * ones, so a truncated read still holds every interval overlapping the time after its oldest end.
   */
  coverage(input: CoverageQuery): CoverageEvidence[] {
    validateMetricSeriesQuery({
      endAt: input.endAt,
      limit: input.limit,
      metricKey: input.metricKey ?? "coverage",
      ...(input.order === undefined ? {} : { order: input.order }),
      startAt: input.startAt,
    });
    const order =
      input.order === "desc"
        ? "end_at DESC, start_at DESC, metric_key DESC"
        : "start_at, metric_key";
    if (input.metricKey) {
      return this.database
        .query<CoverageRow, [string, string, string, number]>(
          `SELECT metric_key AS metricKey, source_scope AS sourceScope,
                  start_at AS startAt, end_at AS endAt, state
           FROM coverage_intervals
           WHERE end_at > ? AND start_at < ? AND metric_key = ?
           ORDER BY ${order} LIMIT ?`,
        )
        .all(input.startAt, input.endAt, input.metricKey, input.limit);
    }
    return this.database
      .query<CoverageRow, [string, string, number]>(
        `SELECT metric_key AS metricKey, source_scope AS sourceScope,
                start_at AS startAt, end_at AS endAt, state
         FROM coverage_intervals
         WHERE end_at > ? AND start_at < ?
         ORDER BY ${order} LIMIT ?`,
      )
      .all(input.startAt, input.endAt, input.limit);
  }

  metricSeries(input: MetricSeriesQuery): MetricObservation[] {
    validateMetricSeriesQuery(input);
    // `desc` keeps the newest `limit` rows; the default keeps the oldest. The unit tiebreak makes
    // `desc` the exact reverse of `asc`.
    const order = input.order === "desc" ? "observed_at DESC, unit DESC" : "observed_at, unit";
    return this.database
      .query<MetricRow, [string, string, string, number]>(
        `SELECT metric_key AS metricKey, observed_at AS observedAt, state,
                missing_reason AS missingReason, value_real AS valueReal,
                value_text AS valueText, unit
         FROM metric_points
         WHERE metric_key = ? AND observed_at >= ? AND observed_at < ?
         ORDER BY ${order} LIMIT ?`,
      )
      .all(input.metricKey, input.startAt, input.endAt, input.limit)
      .map(toMetricObservation);
  }

  *exportMetrics(range: { endAt: string; startAt: string }): IterableIterator<MetricObservation> {
    for (const row of this.database
      .query<MetricRow, [string, string]>(
        `SELECT metric_key AS metricKey, observed_at AS observedAt, state,
                missing_reason AS missingReason, value_real AS valueReal,
                value_text AS valueText, unit
         FROM metric_points
         WHERE observed_at >= ? AND observed_at < ?
         ORDER BY observed_at, metric_key`,
      )
      .iterate(range.startAt, range.endAt)) {
      yield toMetricObservation(row);
    }
  }

  *exportWorkouts(range: { endAt: string; startAt: string }): IterableIterator<Workout> {
    for (const row of this.database
      .query<{ payload: string }, [string, string]>(
        `SELECT payload_json AS payload
         FROM workouts
         WHERE started_at >= ? AND started_at < ?
         ORDER BY started_at ASC, id ASC`,
      )
      .iterate(range.startAt, range.endAt)) {
      yield workoutSchema.parse(JSON.parse(row.payload));
    }
  }
}

function toMetricObservation(row: MetricRow): MetricObservation {
  if (row.state === "missing") {
    if (!row.missingReason) throw new Error("Stored missing metric has no reason");
    return {
      metricKey: row.metricKey,
      observedAt: row.observedAt,
      unit: row.unit,
      value: { reason: row.missingReason, state: "missing" },
    };
  }
  const value = row.valueReal ?? row.valueText;
  if (value === null) throw new Error("Stored observed metric has no value");
  return {
    metricKey: row.metricKey,
    observedAt: row.observedAt,
    unit: row.unit,
    value: { state: "observed", value },
  };
}

function countRows(database: Database, table: string): number {
  return (
    database.query<{ count: number }, []>(`SELECT count(*) AS count FROM ${table}`).get()?.count ??
    0
  );
}
