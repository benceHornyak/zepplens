import type { SyncProgressDetail } from "@zepplens/application";

interface ProgressStream {
  isTTY?: boolean;
  write(text: string): unknown;
}

export interface SyncProgressReporter {
  update(committed: number, detail: SyncProgressDetail): void;
  done(): void;
}

const silent: SyncProgressReporter = { update() {}, done() {} };

/**
 * Shows one self-overwriting progress line on an interactive terminal.
 * Non-interactive output, such as cron logs or `--json`, stays unchanged.
 */
export function createSyncProgressReporter(
  stream: ProgressStream,
  { json = false, now = Date.now, intervalMs = 250 } = {},
): SyncProgressReporter {
  if (json || !stream.isTTY) return silent;
  let shown = false;
  let lastWrite = Number.NEGATIVE_INFINITY;
  let earliest: string | undefined;
  let line = "";
  const render = () => {
    stream.write(`\r\x1b[2K${line}`);
    shown = true;
  };
  return {
    update(committed, { reachedDate }) {
      if (reachedDate && (!earliest || reachedDate < earliest)) earliest = reachedDate;
      const batches = `${committed} ${committed === 1 ? "batch" : "batches"} saved`;
      line = `Syncing… ${batches}${earliest ? ` · back to ${earliest}` : ""} · Ctrl+C stops and keeps progress`;
      const time = now();
      if (time - lastWrite < intervalMs) return;
      lastWrite = time;
      render();
    },
    done() {
      if (!line) return;
      render();
      if (shown) stream.write("\n");
    },
  };
}
