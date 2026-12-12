import { type ArchiveSync, createSyncJob, historyStart } from "../sync-job";
export type SetupSync = ArchiveSync;

// Available only after the login handoff succeeds. Each sync rotates the action URL.
export function setupActions(
  sync: SetupSync,
  signal: AbortSignal,
  finish: (open: boolean) => void,
) {
  const job = createSyncJob(sync, signal);
  let path = "";
  const snapshot = () => {
    const { phase, batches, from } = job.snapshot();
    return { phase, batches, path, ...(from ? { from } : {}) };
  };
  const rotate = () => {
    path = `/setup/${crypto.randomUUID()}`;
    return snapshot();
  };
  return {
    start: rotate,
    snapshot,
    matches: (pathname: string) => !!path && pathname === path,
    drain: job.drain,
    act(action: string | null, history: string | null) {
      if (signal.aborted) return null;
      const { phase, id } = job.snapshot();
      if (action === "progress") return snapshot();
      if (action === "cancel") return job.cancel(id) ? snapshot() : null;
      if (phase === "running") return null;
      if (action === "finish" || (action === "dashboard" && phase === "synced")) {
        path = "";
        finish(action === "dashboard");
        return { phase: "finished" };
      }
      if (action !== "sync" || phase === "synced") return null;
      const from = historyStart(history);
      if (from === false || !job.start(from)) return null;
      return rotate();
    },
  };
}
