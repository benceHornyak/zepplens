import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type DashboardSyncRequest,
  type SyncFailure,
  syncProgressSchema,
} from "@zepplens/contracts";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { apiHeaders } from "../api";
import { statusQueryOptions } from "../queries";
import "./sync-control.css";

const failureHelp: Record<SyncFailure, ReactNode> = {
  auth: (
    <>
      No Zepp session found. Run <code>zepplens setup --open</code> to connect, then sync again.
      <span className="sync-secondary">
        Using encrypted credentials? Start the dashboard with{" "}
        <code>zepplens serve --encrypted-store</code> and pipe the passphrase to it.
      </span>
    </>
  ),
  encrypted:
    "Could not unlock encrypted credentials. Restart the dashboard with the correct passphrase.",
  locked: "Another process is writing to the archive. Wait for it to finish and retry.",
  account: "The signed-in account does not match this archive. Reconnect the original account.",
  rate_limit: "Zepp limited requests. Wait before retrying this import.",
  zepp: "Zepp could not return usable data. Retry later. Completed batches are saved.",
  network: "Could not reach Zepp. Check your connection and retry.",
  unknown: "Sync stopped unexpectedly. Run zepplens diagnostics to check the archive.",
};

const syncKey = ["dashboard-sync"];

async function requestSync(body?: DashboardSyncRequest) {
  const response = await fetch("/api/v1/sync", {
    headers: { ...apiHeaders(), "Content-Type": "application/json" },
    redirect: "error",
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });
  // Another tab may already have started or stopped the same operation.
  if (!response.ok && response.status !== 409) throw new Error("Cannot reach local sync");
  return syncProgressSchema.parse(await response.json());
}

type SyncProps = { onRefresh?: (now: Date) => void };
export function SyncControl(props: SyncProps) {
  const status = useQuery(statusQueryOptions());
  if (status.data?.network?.exposure !== "loopback") return null;
  return <LocalSync {...props} />;
}

function LocalSync({ onRefresh }: SyncProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [range, setRange] = useState("year");
  const [date, setDate] = useState("");
  const client = useQueryClient();
  const lastCompleted = useRef(0);
  const progress = useQuery({
    queryKey: syncKey,
    queryFn: () => requestSync(),
    refetchInterval: (query) => (query.state.data?.phase === "running" ? 800 : 15_000),
    retry: 1,
  });
  const action = useMutation({
    mutationFn: (command: DashboardSyncRequest) => requestSync(command),
    onSuccess: async (data) => {
      await client.cancelQueries({ queryKey: syncKey });
      client.setQueryData(syncKey, data);
    },
  });
  const job = progress.data;
  const running = job?.phase === "running";
  const failed = job?.phase === "failed";
  const unreachable = progress.isError || action.isError;
  useEffect(() => {
    if (
      !job ||
      job.phase === "ready" ||
      job.phase === "running" ||
      job.id === lastCompleted.current
    )
      return;
    lastCompleted.current = job.id;
    onRefresh?.(new Date());
    void client.invalidateQueries({ predicate: (query) => query.queryKey[0] !== syncKey[0] });
  }, [job, client, onRefresh]);

  const latestStartDate = new Date(
    Date.now() - Math.max(0, new Date().getTimezoneOffset()) * 60_000,
  )
    .toISOString()
    .slice(0, 10);
  const open = () => dialog.current?.showModal();
  const brief = unreachable
    ? "Retry"
    : running
      ? `Syncing · ${job.batches}`
      : failed
        ? "Sync failed"
        : "Sync";
  return (
    <section className="sync-control" aria-label="Archive sync">
      <button
        type="button"
        className="sync-now"
        disabled={action.isPending}
        onClick={() => {
          if (running || failed) return open();
          action.mutate({ action: "start" });
        }}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={running ? "sync-running" : ""}
        >
          <path d="M20 5v6h-6M4 19v-6h6M4 9a8 8 0 0 1 14-3l2 5M20 15a8 8 0 0 1-14 3l-2-5" />
        </svg>
        <span>{brief}</span>
      </button>
      <button
        type="button"
        className="sync-more"
        onClick={open}
        aria-label="Sync options and import history"
        aria-haspopup="dialog"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
        >
          <path d="M3 6l5 5 5-5" />
        </svg>
      </button>
      <span className="sync-announcement" role="status">
        {unreachable
          ? "Could not reach sync. Try again."
          : job?.phase === "synced"
            ? "Sync complete"
            : job?.phase === "cancelled"
              ? "Sync stopped"
              : brief}
      </span>
      <dialog ref={dialog} aria-labelledby="sync-title" className="sync-dialog">
        <div className="sync-heading">
          <span className="kicker">Zepp · local archive</span>
          <button
            type="button"
            className="sync-close"
            aria-label="Close sync options"
            onClick={() => dialog.current?.close()}
          >
            ×
          </button>
        </div>
        <h2 id="sync-title">{running ? "Sync in progress" : "Import history"}</h2>
        {unreachable && (
          <p role="alert">Couldn’t reach the local sync service. Check the terminal and retry.</p>
        )}
        {job && job.phase !== "ready" && (
          <p role="status">
            {running
              ? "Saving data"
              : failed
                ? "Sync interrupted"
                : job.phase === "cancelled"
                  ? "Stopped"
                  : "Last sync complete"}
            {job.from ? ` · from ${job.from}` : ""} · {job.batches} batches saved
          </p>
        )}
        {failed && <p role="alert">{failureHelp[job.reason ?? "unknown"]}</p>}
        {running ? (
          <>
            <p>
              Keep ZeppLens running. You can close this panel and browse while records are saved.
            </p>
            <button
              className="sync-submit"
              type="button"
              disabled={action.isPending}
              onClick={() => action.mutate({ action: "cancel", id: job.id })}
            >
              Stop sync
            </button>
          </>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              action.mutate({ action: "start", history: range === "custom" ? date : range });
            }}
          >
            <label htmlFor="sync-range">How far back?</label>
            <select
              id="sync-range"
              value={range}
              onChange={(event) => setRange(event.target.value)}
            >
              <option value="month">Last 30 days</option>
              <option value="year">Last 365 days</option>
              <option value="all">All available since 2010</option>
              <option value="custom">Choose a start date</option>
            </select>
            {range === "custom" && (
              <input
                type="date"
                aria-label="Start date"
                required
                min="2010-01-01"
                max={latestStartDate}
                value={date}
                onChange={(event) => setDate(event.target.value)}
              />
            )}
            <p>
              ZeppLens updates recent data first, then resumes older history. Long imports can take
              a while. Availability depends on Zepp.
            </p>
            <button className="sync-submit" type="submit" disabled={action.isPending}>
              Import history
            </button>
            <button
              className="sync-recent"
              type="button"
              disabled={action.isPending}
              onClick={() => action.mutate({ action: "start" })}
            >
              Sync recent data only
            </button>
          </form>
        )}
      </dialog>
    </section>
  );
}
