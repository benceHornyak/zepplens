export type SetupSync = (signal: AbortSignal, progress: (batches: number) => void) => Promise<void>;

// Available only after the login handoff succeeds. Each state change rotates the action URL.
export function setupActions(
  sync: SetupSync,
  signal: AbortSignal,
  finish: (open: boolean) => void,
) {
  let phase: "ready" | "running" | "failed" | "synced" = "ready";
  let batches = 0;
  let path = "";
  let pending: Promise<void> | undefined;
  const snapshot = () => ({ phase, batches, path });
  const rotate = () => {
    path = `/setup/${crypto.randomUUID()}`;
    return snapshot();
  };
  return {
    start: rotate,
    snapshot,
    matches: (pathname: string) => !!path && pathname === path,
    drain: () => pending,
    act(action: string | null) {
      if (signal.aborted) return null;
      if (action === "progress") return snapshot();
      if (phase === "running") return null;
      if (action === "finish" || (action === "dashboard" && phase === "synced")) {
        path = "";
        finish(action === "dashboard");
        return { phase: "finished" };
      }
      if (action !== "sync" || phase === "synced") return null;
      phase = "running";
      batches = 0;
      pending = sync(signal, (count) => {
        batches = count;
      }).then(
        () => {
          phase = "synced";
        },
        () => {
          phase = "failed";
        },
      );
      return rotate();
    },
  };
}
