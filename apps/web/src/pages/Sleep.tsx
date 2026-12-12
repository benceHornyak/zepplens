import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import type { MetricSeriesRead } from "../api";
import { latestObserved, missingSummary, observedDisplay } from "../components/Charts";
import { RangeControl } from "../components/RangeControl";
import { type RangeDays, rangeHeading, recentRange } from "../lib/time";
import { metricQueryOptions } from "../queries";
import { MetricPage } from "./Metrics";

interface StageDescriptor {
  key: "sleep_deep_minutes" | "sleep_light_minutes" | "sleep_awake_minutes";
  label: string;
}

const sleepStages: readonly StageDescriptor[] = [
  { key: "sleep_deep_minutes", label: "Deep sleep" },
  { key: "sleep_light_minutes", label: "Light sleep" },
  { key: "sleep_awake_minutes", label: "Awake" },
];

export function SleepPage() {
  const [days, setDays] = useState<RangeDays>(7);
  const range = useMemo(() => recentRange(days), [days]);
  const sleep = useQuery(metricQueryOptions("sleep_total_minutes", range));
  const deep = useQuery(metricQueryOptions("sleep_deep_minutes", range));
  const light = useQuery(metricQueryOptions("sleep_light_minutes", range));
  const awake = useQuery(metricQueryOptions("sleep_awake_minutes", range));

  const sleepStatus = sleep.isError ? "error" : sleep.isPending ? "loading" : "ready";
  const stageQueries: Record<StageDescriptor["key"], UseQueryResult<MetricSeriesRead>> = {
    sleep_awake_minutes: awake,
    sleep_deep_minutes: deep,
    sleep_light_minutes: light,
  };

  return (
    <div className="page-stack">
      <MetricPage
        controls={<RangeControl label="Sleep date range" onChange={setDays} value={days} />}
        data={sleep.data?.observations}
        heading={rangeHeading(days)}
        onRetry={() => void sleep.refetch()}
        status={sleepStatus}
        subtitle="Nightly totals from the daily Zepp summary. Missing nights are never drawn as zero."
        title="Sleep archive"
        truncated={sleep.data?.truncated ?? false}
        unit="minutes"
      />
      <section aria-labelledby="sleep-stages-heading" className="panel sleep-stages-panel">
        <div className="section-heading">
          <div>
            <span className="kicker">Stage breakdown</span>
            <h2 id="sleep-stages-heading">Sleep stages</h2>
          </div>
          <span className="unit-tag">{rangeHeading(days)}</span>
        </div>
        <p className="panel-subtitle">
          Observed stage durations from the daily summary. Missing stages stay blank and are never
          drawn as zero.
        </p>
        <div className="sleep-stages-grid">
          {sleepStages.map((stage) => (
            <SleepStageCard key={stage.key} label={stage.label} query={stageQueries[stage.key]} />
          ))}
        </div>
      </section>
    </div>
  );
}

function SleepStageCard({
  label,
  query,
}: {
  label: string;
  query: UseQueryResult<MetricSeriesRead>;
}) {
  if (query.isPending) {
    return (
      <article className="stage-card">
        <span className="kicker">{label}</span>
        <p className="series-status" role="status">
          Reading stage archive…
        </p>
      </article>
    );
  }
  if (query.isError) {
    return (
      <article className="stage-card">
        <span className="kicker">{label}</span>
        <div className="stage-error" role="alert">
          <p>Could not read {label.toLowerCase()} observations.</p>
          <button className="text-button" onClick={() => void query.refetch()} type="button">
            Retry
          </button>
        </div>
      </article>
    );
  }

  const observations = query.data?.observations ?? [];
  const observed = observations.filter(
    (item) => item.value.state === "observed" && typeof item.value.value === "number",
  );
  const latest = latestObserved(observations);
  const display = observedDisplay(latest);
  const missing = missingSummary(observations);

  return (
    <article className="stage-card">
      <span className="kicker">{label}</span>
      <div className="stage-value">
        <strong>{display.value}</strong>
        <span>{display.unit}</span>
      </div>
      <p className="stage-meta">
        {observed.length > 0
          ? `${observed.length} observed ${observed.length === 1 ? "night" : "nights"}${latest ? ` · latest ${new Date(latest.observedAt).toLocaleDateString()}` : ""}`
          : "No observed nights in this range"}
      </p>
      {missing && <p className="chart-missing">Missing, not drawn: {missing}</p>}
      {!observations.length && (
        <p className="stage-empty">Not fetched or not provided in this range.</p>
      )}
      {query.data?.truncated && !!observations.length && (
        <p className="chart-missing" role="note">
          {`Showing the newest ${observations.length} samples.`}
        </p>
      )}
    </article>
  );
}
