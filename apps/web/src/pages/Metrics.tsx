import { useQuery } from "@tanstack/react-query";
import type { MetricObservationContract } from "@zepplens/contracts";
import { type ReactNode, useState } from "react";
import { SparkChart } from "../components/Charts";
import { useHistoryRange } from "../components/RangeControl";
import { HonestEmpty } from "../components/States";
import { metricQueryOptions } from "../queries";

export const metricLabels: Record<string, { label: string; unit: string }> = {
  steps: { label: "Daily movement", unit: "steps" },
  distance_meters: { label: "Distance", unit: "m" },
  active_calories_kcal: { label: "Active calories", unit: "kcal" },
  heart_rate: { label: "Heart rate", unit: "bpm" },
  resting_heart_rate: { label: "Resting heart rate", unit: "bpm" },
  hrv_ms: { label: "Sleep HRV", unit: "ms" },
  readiness_score: { label: "Readiness", unit: "score" },
  training_load: { label: "Training load", unit: "score" },
  body_weight_kg: { label: "Body weight", unit: "kg" },
  vo2_max: { label: "VO₂ max", unit: "ml/kg/min" },
  recovery_time_hours: { label: "Recovery time", unit: "hours" },
  body_charge: { label: "Body charge", unit: "score" },
  sleep_deep_minutes: { label: "Sleep deep", unit: "min" },
  sleep_light_minutes: { label: "Sleep light", unit: "min" },
  sleep_awake_minutes: { label: "Sleep awake", unit: "min" },
};

export function MetricsPage() {
  const [metric, setMetric] = useState("steps");
  const { controls, heading, range, pagination, resetPage } = useHistoryRange(
    7,
    "Metric date range",
  );
  const selectedMetric = useQuery({ ...metricQueryOptions(metric, range), gcTime: 60_000 });
  const first = selectedMetric.data?.observations[0]?.observedAt;
  // Include the boundary instant again so observations tied across pages are visible.
  const olderEnd =
    first && selectedMetric.data?.truncated
      ? new Date(Date.parse(first) + 1).toISOString()
      : undefined;
  const status = selectedMetric.isError ? "error" : selectedMetric.isPending ? "loading" : "ready";

  return (
    <div className="page-stack">
      <div className="controls-bar">
        <div className="control-field">
          <label htmlFor="metric-select">Metric</label>
          <select
            id="metric-select"
            onChange={(event) => {
              resetPage();
              setMetric(event.target.value);
            }}
            value={metric}
          >
            {Object.entries(metricLabels).map(([key, { label }]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </div>
        {controls}
      </div>
      <MetricPage
        controls={pagination(olderEnd)}
        data={selectedMetric.data?.observations}
        heading={heading}
        onRetry={() => void selectedMetric.refetch()}
        status={status}
        subtitle="Observed values remain separate from gaps."
        title={metricLabels[metric]?.label ?? metric}
        truncated={selectedMetric.data?.truncated ?? false}
        unit={metricLabels[metric]?.unit ?? ""}
      />
    </div>
  );
}

export function MetricPage({
  title,
  subtitle,
  data,
  truncated,
  unit,
  status = "ready",
  onRetry,
  heading = "Last seven days",
  controls,
}: {
  title: string;
  subtitle: string;
  data: MetricObservationContract[] | undefined;
  /** The server kept only the newest points of the range (`x-zepplens-truncated`). */
  truncated: boolean;
  unit: string;
  status?: "loading" | "error" | "ready";
  onRetry?: (() => void) | undefined;
  heading?: string;
  controls?: ReactNode | undefined;
}) {
  return (
    <div className="page-stack">
      <section className="page-title">
        <span className="kicker">Local series</span>
        <h1>{title}</h1>
        <p>{subtitle}</p>
      </section>
      <section className="panel detail-chart">
        <div className="section-heading">
          <div>
            <h2>{heading}</h2>
          </div>
          <div className="section-heading-actions">
            {controls}
            <span className="unit-tag">{unit}</span>
          </div>
        </div>
        {status === "loading" ? (
          <p className="series-status" role="status">
            Reading metric archive…
          </p>
        ) : status === "error" ? (
          <div className="error-state" role="alert">
            <strong>Could not read observations for this metric.</strong>
            <span>Check that ZeppLens is still serving and try again.</span>
            <button className="text-button" onClick={onRetry} type="button">
              Retry
            </button>
          </div>
        ) : (
          <>
            <SparkChart data={data} large />
            {truncated && !!data?.length && (
              <p className="chart-missing" role="note">
                {`Showing the newest ${data.length} samples; older samples in this range were not read and are not drawn.`}
              </p>
            )}
            {!data?.length && (
              <HonestEmpty
                title="No observations in this range"
                body="Run a sync or inspect Data health to distinguish not fetched from not provided."
              />
            )}
          </>
        )}
      </section>
    </div>
  );
}
