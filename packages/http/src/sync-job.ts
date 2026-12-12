import {
  calendarDateSchema,
  type DashboardSyncProgress,
  type SyncFailure,
} from "@zepplens/contracts";
export class GuidedSyncError extends Error {
  constructor(readonly reason: SyncFailure) {
    super(reason);
  }
}
export type ArchiveSync = (
  signal: AbortSignal,
  progress: (batches: number) => void,
  backfillFrom?: string,
) => Promise<void>;

// Both the UTC workout API and local-date band API must accept the requested day.
export function historyStart(value: string | null, now = new Date()): string | undefined | false {
  if (value === null) return undefined;
  const today = new Date(Math.min(now.getTime(), now.getTime() - now.getTimezoneOffset() * 60_000));
  const firstDay = "2010-01-01";
  if (value === "all") return firstDay;
  if (value === "month" || value === "year") {
    today.setUTCDate(today.getUTCDate() - (value === "month" ? 29 : 364));
    return today.toISOString().slice(0, 10);
  }
  return value >= firstDay &&
    value <= today.toISOString().slice(0, 10) &&
    calendarDateSchema.safeParse(value).success
    ? value
    : false;
}

/** One writer per listener. The CLI also holds the archive's inter-process write lock. */
export function createSyncJob(sync: ArchiveSync, shutdown: AbortSignal) {
  let phase: DashboardSyncProgress["phase"] = "ready";
  let reason: SyncFailure | undefined;
  let batches = 0;
  let id = 0;
  let controller: AbortController | undefined;
  let pending: Promise<void> | undefined;
  let from: string | undefined;
  return {
    snapshot: () => ({
      phase,
      batches,
      id,
      ...(reason ? { reason } : {}),
      ...(from ? { from } : {}),
    }),
    drain: () => pending,
    cancel(expectedId: number) {
      if (phase !== "running" || id !== expectedId) return false;
      controller?.abort();
      return true;
    },
    start(startDate?: string) {
      if (shutdown.aborted || phase === "running") return false;
      reason = undefined;
      phase = "running";
      batches = 0;
      from = startDate;
      id++;
      controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, shutdown]);
      pending = (async () => {
        try {
          await sync(
            signal,
            (count) => {
              batches = count;
            },
            from,
          );
          phase = "synced";
        } catch (error) {
          phase = signal.aborted ? "cancelled" : "failed";
          if (!signal.aborted) reason = error instanceof GuidedSyncError ? error.reason : "unknown";
        }
      })();
      return true;
    },
  };
}
