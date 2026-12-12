import { useQuery } from "@tanstack/react-query";
import {
  type CoverageResponseContract,
  dailyMetricKeys,
  type HealthStatusContract,
  maxCoverageLimit,
  newestCompleteCoverage,
  summarizeCoverage,
} from "@zepplens/contracts";
import { type ReactNode, useMemo, useState } from "react";
import { RangeControl } from "../components/RangeControl";
import { type RangeDays, rangeHeading, recentRange } from "../lib/time";
import { coverageQueryOptions } from "../queries";

export function DataHealth({ status }: { status: HealthStatusContract | undefined }) {
  const [days, setDays] = useState<RangeDays>(30);
  const coverageRange = useMemo(() => recentRange(days), [days]);
  const coverage = useQuery(coverageQueryOptions(coverageRange));
  return (
    <DataHealthView
      coverage={coverage.isError ? "error" : coverage.data}
      coverageRange={coverageRange}
      days={days}
      onDaysChange={setDays}
      onRetry={() => void coverage.refetch()}
      status={status}
    />
  );
}

export function DataHealthView({
  coverage,
  coverageRange,
  status,
  days = 30,
  onDaysChange,
  onRetry,
}: {
  /** A newest-first coverage read of `coverageRange`. */
  coverage: CoverageResponseContract | "error" | undefined;
  coverageRange: { endAt: string; startAt: string };
  status: HealthStatusContract | undefined;
  days?: RangeDays;
  onDaysChange?: ((days: RangeDays) => void) | undefined;
  onRetry?: (() => void) | undefined;
}) {
  const rows = [
    ["Cloud fetch", syncStatusCopy(status?.lastSync).health],
    ["Metric points (observed values and missing markers)", String(status?.counts.metrics ?? 0)],
    ["Raw provenance", String(status?.counts.rawRecords ?? 0)],
    ["Coverage conclusions", String(status?.counts.coverage ?? 0)],
  ];
  return (
    <div className="page-stack">
      <section className="page-title">
        <span className="kicker">Evidence, not optimism</span>
        <h1>Data health</h1>
        <p>Fetch, storage, and coverage facts are shown independently.</p>
      </section>
      <section className="panel health-table" aria-label="Data health status">
        {rows.map(([label, value]) => (
          <div key={label}>
            <span>{label}</span>
            <strong>{value}</strong>
          </div>
        ))}
      </section>
      <CoverageSummary
        coverage={coverage}
        days={days}
        onDaysChange={onDaysChange}
        onRetry={onRetry}
        range={coverageRange}
      />
    </div>
  );
}

function CoverageSummary({
  coverage,
  days,
  onDaysChange,
  onRetry,
  range,
}: {
  coverage: CoverageResponseContract | "error" | undefined;
  days: RangeDays;
  onDaysChange?: ((days: RangeDays) => void) | undefined;
  onRetry?: (() => void) | undefined;
  range: { endAt: string; startAt: string };
}) {
  let body: ReactNode;
  if (coverage === undefined) body = <p role="status">Reading coverage…</p>;
  else if (coverage === "error")
    body = (
      <div className="error-state" role="alert">
        <p>Coverage could not be read.</p>
        {onRetry && (
          <button className="text-button" onClick={onRetry} type="button">
            Retry
          </button>
        )}
      </div>
    );
  else {
    // A truncated read is summarized only over the recent time it fully describes, so unread
    // older intervals are never reported as "never fetched".
    const read = newestCompleteCoverage(coverage, range);
    const rows = summarizeCoverage(read.intervals, read.range, [...dailyMetricKeys, "heart_rate"]);
    body = (
      <>
        <div className="panel health-table">
          {rows.map((row) => (
            <div key={row.metricKey}>
              <span>{row.metricKey}</span>
              <strong>{coverageText(row)}</strong>
            </div>
          ))}
        </div>
        {read.truncated && (
          <p role="note">
            {`More than ${maxCoverageLimit} coverage intervals fall in this window, so only the newest were read: the counts cover ${new Date(read.range.startAt).toLocaleString()} onward, and earlier time is not counted as never fetched.`}
          </p>
        )}
      </>
    );
  }
  return (
    <section aria-labelledby="coverage-heading">
      <div className="section-heading">
        <div>
          <span className="kicker">Coverage</span>
          <h2 id="coverage-heading">{`${rangeHeading(days)}, per metric`}</h2>
        </div>
        {onDaysChange && (
          <RangeControl label="Coverage date range" onChange={onDaysChange} value={days} />
        )}
      </div>
      <p>
        Counts are coverage intervals: one per day for daily metrics, one per sync window for other
        streams. Fetched empty means the source answered with no value. Recorded not fetched means
        the source did not serve the stream, for example because it is unsupported. Never fetched is
        time in this window with no coverage record at all.
      </p>
      {body}
    </section>
  );
}

function coverageText(row: ReturnType<typeof summarizeCoverage>[number]) {
  const parts = [
    row.fetchedPresent && `${row.fetchedPresent} fetched with data`,
    row.fetchedEmpty && `${row.fetchedEmpty} fetched empty`,
    row.notFetched && `${row.notFetched} recorded not fetched`,
    row.failed && `${row.failed} failed`,
  ].filter(Boolean);
  if (!parts.length) return "Never fetched in this window";
  const day = 86_400_000;
  if (row.uncoveredMilliseconds >= day) {
    const days = Math.round(row.uncoveredMilliseconds / day);
    parts.push(`never fetched: ${days} ${days === 1 ? "day" : "days"}`);
  } else if (row.uncoveredMilliseconds > 0) {
    parts.push("never fetched: under 1 day");
  }
  return parts.join(" · ");
}

/** Sidebar and Data health wording for the most recent sync run; only success reads as ready. */
export function syncStatusCopy(lastSync: HealthStatusContract["lastSync"] | undefined) {
  if (!lastSync) return { health: "Not fetched", sidebar: "Awaiting first sync" };
  const when = new Date(lastSync.completedAt ?? lastSync.startedAt).toLocaleString();
  switch (lastSync.status) {
    case "succeeded":
      return { health: `Last sync succeeded · ${when}`, sidebar: "Local archive ready" };
    case "running":
      return { health: `Sync running since ${when}`, sidebar: "Sync in progress" };
    case "failed":
      return { health: `Last sync failed · ${when}`, sidebar: "Last sync failed" };
    case "partial":
      return { health: `Last sync incomplete · ${when}`, sidebar: "Last sync incomplete" };
    case "cancelled":
      return { health: `Last sync cancelled · ${when}`, sidebar: "Last sync cancelled" };
    default:
      return {
        health: `Last sync ${lastSync.status} · ${when}`,
        sidebar: `Last sync ${lastSync.status}`,
      };
  }
}
