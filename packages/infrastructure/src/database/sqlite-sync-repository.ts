import type { Database } from "bun:sqlite";
import type { SyncBatch, SyncCursor, SyncRepository, SyncRunStatus } from "@zepplens/application";
import { workoutSchema } from "@zepplens/contracts";

export class SqliteSyncRepository implements SyncRepository {
  constructor(
    private readonly database: Database,
    private readonly source = "zepp",
  ) {
    if (!source) throw new Error("Sync source is required");
  }

  async beginRun(runId: string, startedAt: string): Promise<void> {
    this.database.run(
      "INSERT INTO sync_runs (id, source, started_at, status) VALUES (?, ?, ?, 'running')",
      [runId, this.source, startedAt],
    );
  }

  async commitBatch(runId: string, batch: SyncBatch): Promise<void> {
    const commit = this.database.transaction(() => {
      const rawRecordIds = batch.rawRecords.map((record) => {
        const checksum = sha256(record.payloadJson);
        this.database.run(
          `INSERT INTO raw_records
            (source, endpoint, source_scope, source_record_key, fetched_at, observed_start,
             observed_end, payload_json, payload_sha256, sync_run_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (source, endpoint, source_scope, payload_sha256) DO NOTHING`,
          [
            this.source,
            record.endpoint,
            record.sourceScope,
            record.sourceRecordKey ?? null,
            record.fetchedAt,
            record.observedStart ?? null,
            record.observedEnd ?? null,
            record.payloadJson,
            checksum,
            runId,
          ],
        );
        const stored = this.database
          .query<{ id: number }, [string, string, string, string]>(
            `SELECT id FROM raw_records
             WHERE source = ? AND endpoint = ? AND source_scope = ? AND payload_sha256 = ?`,
          )
          .get(this.source, record.endpoint, record.sourceScope, checksum);
        if (!stored) throw new Error("Raw record could not be persisted");
        return stored.id;
      });

      for (const metric of batch.metrics) {
        const rawRecordId = resolveRawRecordId(metric.rawRecordIndex, rawRecordIds);
        const missingReason = metric.value.state === "missing" ? metric.value.reason : null;
        const value = metric.value.state === "observed" ? metric.value.value : null;
        const valueReal = typeof value === "number" ? value : null;
        const valueText = typeof value === "string" ? value : null;
        this.database.run(
          `INSERT INTO metric_points
            (metric_key, observed_at, state, missing_reason, value_real, value_text, unit, raw_record_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (metric_key, observed_at, unit) DO UPDATE SET
             state = excluded.state,
             missing_reason = excluded.missing_reason,
             value_real = excluded.value_real,
             value_text = excluded.value_text,
             raw_record_id = excluded.raw_record_id
           WHERE excluded.state = 'observed' OR metric_points.state = 'missing'`,
          [
            metric.metricKey,
            metric.observedAt,
            metric.value.state,
            missingReason,
            valueReal,
            valueText,
            metric.unit,
            rawRecordId,
          ],
        );
      }

      for (const { rawRecordIndex, ...workout } of batch.workouts ?? []) {
        workoutSchema.parse(workout);
        const rawId = resolveRawRecordId(rawRecordIndex, rawRecordIds);
        if (rawId === null) throw new Error("Workout provenance is required");
        this.database.run(
          `INSERT INTO workouts(id,started_at,ended_at,payload_json,raw_record_id)
          VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET started_at=excluded.started_at,
          ended_at=excluded.ended_at,payload_json=excluded.payload_json,raw_record_id=excluded.raw_record_id`,
          [workout.id, workout.startedAt, workout.endedAt, JSON.stringify(workout), rawId],
        );
      }

      const coverageScope = batch.coverageScope ?? batch.cursor.sourceScope;
      this.#supersedePlaceholders(runId, batch, coverageScope);
      for (const coverage of batch.coverage) {
        this.database.run(
          `INSERT INTO coverage_intervals
            (metric_key, source_scope, start_at, end_at, state, sync_run_id)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (metric_key, source_scope, start_at, end_at) DO UPDATE SET
             state = excluded.state,
             sync_run_id = excluded.sync_run_id`,
          [
            coverage.metricKey,
            coverageScope,
            coverage.startAt,
            coverage.endAt,
            coverage.state,
            runId,
          ],
        );
      }
      this.#reconcileCoverage(batch);

      if (!batch.skipCursorUpdate) {
        this.database.run(
          `INSERT INTO sync_cursors
            (source, endpoint, source_scope, cursor, updated_at, last_successful_run_id)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (source, endpoint, source_scope) DO UPDATE SET
             cursor = excluded.cursor,
             updated_at = excluded.updated_at,
             last_successful_run_id = excluded.last_successful_run_id`,
          [
            this.source,
            batch.cursor.endpoint,
            batch.cursor.sourceScope,
            batch.cursor.value,
            new Date().toISOString(),
            runId,
          ],
        );
      }
    });
    commit();
  }

  /**
   * Coverage never claims less than the archive holds. A window that contains stored observed
   * points of its metric (or stored workouts, for `workouts`) reads `fetched_present`, whatever
   * a later fetch concluded: when a re-sync returns nothing for data already stored (for example
   * because Zepp removed it upstream), the stored points stay and so does that claim, while the
   * row's run still records that the window was fetched again. This runs over every row of the
   * batch's metrics that its conclusions or new points touch, so it also covers rows that new
   * points land in later.
   */
  #reconcileCoverage(batch: SyncBatch): void {
    const touched = new Map<string, { from: string; to: string }>();
    const touch = (metricKey: string, from: string, to: string) => {
      const range = touched.get(metricKey);
      touched.set(metricKey, {
        from: range && range.from < from ? range.from : from,
        to: range && range.to > to ? range.to : to,
      });
    };
    for (const { endAt, metricKey, startAt } of batch.coverage) touch(metricKey, startAt, endAt);
    for (const { metricKey, observedAt, value } of batch.metrics) {
      if (value.state === "observed") touch(metricKey, observedAt, observedAt);
    }
    for (const { startedAt } of batch.workouts ?? []) touch("workouts", startedAt, startedAt);
    for (const [metricKey, { from, to }] of touched) {
      this.database.run(
        `UPDATE coverage_intervals SET state = 'fetched_present'
         WHERE metric_key = ? AND state <> 'fetched_present' AND start_at <= ? AND end_at > ?
           AND (EXISTS (SELECT 1 FROM metric_points
                        WHERE metric_points.metric_key = coverage_intervals.metric_key
                          AND metric_points.state = 'observed'
                          AND metric_points.observed_at >= coverage_intervals.start_at
                          AND metric_points.observed_at < coverage_intervals.end_at)
                OR (coverage_intervals.metric_key = 'workouts'
                    AND EXISTS (SELECT 1 FROM workouts
                                WHERE workouts.started_at >= coverage_intervals.start_at
                                  AND workouts.started_at < coverage_intervals.end_at)))`,
        [metricKey, to, from],
      );
    }
  }

  /**
   * A source that cannot yet place one metric inside a fetch records that metric's conclusion
   * on the fetch's own window, the window its other metrics share (band heart rate before any
   * source UTC offset is known sits on the requested calendar day). When a later run's batch
   * places such a metric on windows of its own, an earlier run's conclusion for it exactly on
   * one of the batch's shared windows it overlaps was that placeholder, and is replaced, so one
   * fetched day never carries two overlapping conclusions for the metric. Batches whose
   * metrics all share their windows, such as each extended stream's, are left as they are.
   */
  #supersedePlaceholders(runId: string, batch: SyncBatch, coverageScope: string): void {
    const byKey = new Map<string, { endAt: string; metrics: Set<string>; startAt: string }>();
    for (const { endAt, metricKey, startAt } of batch.coverage) {
      const window = byKey.get(`${startAt}/${endAt}`) ?? { endAt, metrics: new Set(), startAt };
      byKey.set(`${startAt}/${endAt}`, window);
      window.metrics.add(metricKey);
    }
    const windows = [...byKey.values()];
    const shared = windows.filter(({ metrics }) => metrics.size > 1);
    for (const metricKey of new Set(batch.coverage.map(({ metricKey }) => metricKey))) {
      const own = windows.filter(({ metrics }) => metrics.has(metricKey));
      if (own.some(({ metrics }) => metrics.size > 1)) continue;
      for (const placeholder of shared) {
        const overlapped = own.some(
          (window) => window.startAt < placeholder.endAt && placeholder.startAt < window.endAt,
        );
        if (!overlapped) continue;
        this.database.run(
          `DELETE FROM coverage_intervals
           WHERE metric_key = ? AND source_scope = ? AND start_at = ? AND end_at = ?
             AND (sync_run_id IS NULL OR sync_run_id <> ?)`,
          [metricKey, coverageScope, placeholder.startAt, placeholder.endAt, runId],
        );
      }
    }
  }

  async finishRun(runId: string, status: SyncRunStatus, completedAt: string): Promise<void> {
    const result = this.database.run(
      "UPDATE sync_runs SET status = ?, completed_at = ? WHERE id = ? AND status = 'running'",
      [status, completedAt, runId],
    );
    if (result.changes !== 1) throw new Error("Sync run is not active");
  }

  async loadCursors(): Promise<SyncCursor[]> {
    return this.database
      .query<SyncCursor, [string]>(
        `SELECT endpoint, source_scope AS sourceScope, cursor AS value
         FROM sync_cursors WHERE source = ? ORDER BY endpoint, source_scope`,
      )
      .all(this.source);
  }
}

function resolveRawRecordId(index: number | undefined, ids: readonly number[]): number | null {
  if (index === undefined) return null;
  if (!Number.isSafeInteger(index) || index < 0 || index >= ids.length) {
    throw new Error("Metric references an invalid raw record");
  }
  return ids[index] ?? null;
}

function sha256(value: string): string {
  return new Bun.CryptoHasher("sha256").update(value).digest("hex");
}
