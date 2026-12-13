import type { Workout } from "@zepplens/contracts";
import type { ObservedValue } from "@zepplens/domain";

export type SyncRunStatus = "succeeded" | "failed" | "cancelled";

export interface SyncCursor {
  endpoint: string;
  sourceScope: string;
  value: string;
}

export interface RawHealthRecord {
  endpoint: string;
  fetchedAt: string;
  observedEnd?: string;
  observedStart?: string;
  payloadJson: string;
  sourceRecordKey?: string;
  sourceScope: string;
}

export interface MetricObservation {
  metricKey: string;
  observedAt: string;
  rawRecordIndex?: number;
  unit: string;
  value: ObservedValue<number | string>;
}

export interface CoverageInterval {
  endAt: string;
  metricKey: string;
  startAt: string;
  state: "not_fetched" | "fetched_empty" | "fetched_present" | "failed";
}

export interface SyncBatch {
  workouts?: (Workout & { rawRecordIndex: number })[];
  coverage: CoverageInterval[];
  /** Coverage source scope; defaults to `cursor.sourceScope` when omitted. */
  coverageScope?: string;
  cursor: SyncCursor;
  metrics: MetricObservation[];
  rawRecords: RawHealthRecord[];
  /** Records coverage (e.g. a failed backfill chunk) without advancing `sync_cursors`. */
  skipCursorUpdate?: boolean;
}

export interface SyncDataSource {
  fetch(input: { cursors: readonly SyncCursor[]; signal?: AbortSignal }): AsyncIterable<SyncBatch>;
}

export interface SyncRepository {
  beginRun(runId: string, startedAt: string): Promise<unknown>;
  commitBatch(runId: string, batch: SyncBatch): Promise<unknown>;
  finishRun(runId: string, status: SyncRunStatus, completedAt: string): Promise<unknown>;
  loadCursors(): Promise<SyncCursor[]>;
}

export class SyncCancelledError extends Error {
  constructor() {
    super("Sync was cancelled");
    this.name = "SyncCancelledError";
  }
}

export interface SyncProgressDetail {
  /** Earliest UTC calendar date covered by the committed batch, if it recorded coverage. */
  reachedDate?: string;
}

function earliestCoverageDate(batch: SyncBatch): string | undefined {
  let earliest: string | undefined;
  for (const interval of batch.coverage) {
    if (!earliest || interval.startAt < earliest) earliest = interval.startAt;
  }
  return earliest?.slice(0, 10);
}

interface SyncHealthDataOptions {
  createRunId?: () => string;
  now?: () => Date;
}

export class SyncHealthData {
  readonly #createRunId: () => string;
  readonly #now: () => Date;

  constructor(
    private readonly source: SyncDataSource,
    private readonly repository: SyncRepository,
    options: SyncHealthDataOptions = {},
  ) {
    this.#createRunId = options.createRunId ?? (() => crypto.randomUUID());
    this.#now = options.now ?? (() => new Date());
  }

  async execute(
    signal?: AbortSignal,
    onProgress?: (committed: number, detail: SyncProgressDetail) => void,
  ): Promise<{ batchesCommitted: number; runId: string; status: "succeeded" }> {
    const runId = this.#createRunId();
    await this.repository.beginRun(runId, this.#now().toISOString());
    let batchesCommitted = 0;
    try {
      assertNotAborted(signal);
      const cursors = await this.repository.loadCursors();
      for await (const batch of this.source.fetch({ cursors, ...(signal ? { signal } : {}) })) {
        assertNotAborted(signal);
        await this.repository.commitBatch(runId, batch);
        if (!batch.skipCursorUpdate) {
          batchesCommitted += 1;
          const reachedDate = earliestCoverageDate(batch);
          onProgress?.(batchesCommitted, reachedDate ? { reachedDate } : {});
        }
      }
      assertNotAborted(signal);
      await this.repository.finishRun(runId, "succeeded", this.#now().toISOString());
      return { batchesCommitted, runId, status: "succeeded" };
    } catch (error) {
      const status = isAbort(error, signal) ? "cancelled" : "failed";
      await this.repository.finishRun(runId, status, this.#now().toISOString());
      if (status === "cancelled" && !(error instanceof SyncCancelledError)) {
        throw new SyncCancelledError();
      }
      throw error;
    }
  }
}

function assertNotAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new SyncCancelledError();
}

function isAbort(error: unknown, signal: AbortSignal | undefined): boolean {
  return error instanceof SyncCancelledError || signal?.aborted === true;
}
