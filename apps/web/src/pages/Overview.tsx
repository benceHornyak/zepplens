import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import {
  type CoverageIntervalContract,
  type CoverageResponseContract,
  type HealthStatusContract,
  type MetricObservationContract,
  newestCompleteCoverage,
  summarizeCoverage,
} from "@zepplens/contracts";
import { useState } from "react";
import { latestObserved, MiniBars, observedDisplay } from "../components/Charts";
import { ConnectZepp, ErrorState, LoadingState } from "../components/States";
import { useArchiveNow } from "../lib/archive-clock";
import { type DayRange, dayMs, recentRange } from "../lib/time";
import { coverageQueryOptions, metricQueryOptions } from "../queries";

export function Overview({ status }: { status: UseQueryResult<HealthStatusContract> }) {
  const range = recentRange(7, useArchiveNow());
  const steps = useQuery({ ...metricQueryOptions("steps", range), enabled: status.isSuccess });
  const sleep = useQuery({
    ...metricQueryOptions("sleep_total_minutes", range),
    enabled: status.isSuccess,
  });
  const heart = useQuery({ ...metricQueryOptions("heart_rate", range), enabled: status.isSuccess });

  const [selection, setSelection] = useState("Steps");
  const selected = selection === "Steps" ? steps : sleep;
  const date = new Date(range.endAt);
  const firstDay = new Date(date);
  firstDay.setDate(date.getDate() - 6);
  const formatDate = (day: Date) =>
    day.toLocaleDateString(undefined, { month: "short", day: "numeric" });

  if (status.isLoading) return <LoadingState />;
  if (status.isError) return <ErrorState onRetry={() => void status.refetch()} />;
  const neverSynced = !status.data?.lastSync;

  return (
    <div className="page-stack">
      <div className="week-heading">
        <h1>Weekly overview</h1>
        <span>
          {formatDate(firstDay)} – {formatDate(date)}, {date.getFullYear()}
        </span>
      </div>
      {neverSynced && <ConnectZepp />}
      <section className="metric-grid" aria-label="Recent health metrics">
        <MetricHero
          observations={heart.data?.observations}
          range={range}
          series={heart.isError ? "error" : heart.isPending ? "loading" : "ready"}
        />
        <MetricCard
          data={steps.data?.observations}
          label="Steps"
          range={range}
          status={steps.isError ? "error" : steps.isPending ? "loading" : "ready"}
        />
        <MetricCard
          data={sleep.data?.observations}
          label="Sleep"
          range={range}
          status={sleep.isError ? "error" : sleep.isPending ? "loading" : "ready"}
        />
      </section>
      <section className="panel timeline-panel" data-metric={selection}>
        <div className="section-heading">
          <div>
            <span className="kicker">Last seven days</span>
            <h2>{selection === "Steps" ? "Daily steps" : "Sleep in minutes"}</h2>
          </div>
          <fieldset className="range-control" aria-label="Weekly metric">
            {["Steps", "Sleep"].map((label) => (
              <button
                type="button"
                key={label}
                aria-pressed={selection === label}
                className={selection === label ? "range-button active" : "range-button"}
                onClick={() => setSelection(label)}
              >
                {label}
              </button>
            ))}
          </fieldset>
        </div>
        {selected.isPending ? (
          <p className="series-status" role="status">
            Reading archive…
          </p>
        ) : selected.isError ? (
          <div className="error-state" role="alert">
            <strong>Could not read observations.</strong>
            <button className="text-button" onClick={() => void selected.refetch()} type="button">
              Retry
            </button>
          </div>
        ) : (
          <MiniBars data={selected.data.observations} range={range} expanded />
        )}
      </section>
      <ArchiveCard counts={status.data?.counts} />
    </div>
  );
}

function MetricHero({
  observations,
  range,
  series,
}: {
  observations: MetricObservationContract[] | undefined;
  range: DayRange;
  series: "error" | "loading" | "ready";
}) {
  const data = latestObserved(observations);
  // Coverage is only needed to explain an absence: fetched-but-empty versus never fetched.
  const coverage = useQuery({
    ...coverageQueryOptions(range, "heart_rate"),
    enabled: series === "ready" && !data,
  });
  return (
    <HeartRateHero
      coverage={coverage.isError ? "error" : coverage.data}
      latest={data}
      observations={observations}
      range={range}
      series={series}
    />
  );
}

export function HeartRateHero({
  coverage,
  latest,
  observations,
  range,
  series,
}: {
  /** A newest-first coverage read of `range`, which is the last seven days. */
  coverage: CoverageResponseContract | "error" | undefined;
  latest: MetricObservationContract | undefined;
  observations?: MetricObservationContract[] | undefined;
  range: DayRange;
  series: "error" | "loading" | "ready";
}) {
  const display = observedDisplay(latest);
  return (
    <article className="signal-card">
      <span className="kicker">Latest heart rate</span>
      <div className="reading">
        <strong>{display.value}</strong>
        <span>{display.unit || "No samples"}</span>
      </div>
      {latest && observations && (
        <HeartPlot data={observations} end={Date.parse(latest.observedAt)} />
      )}
      <p>
        {latest
          ? new Date(latest.observedAt).toLocaleString()
          : series === "error"
            ? "Heart-rate samples could not be read from the local archive."
            : series === "loading"
              ? "Reading heart-rate samples…"
              : heartRateAbsence(coverage, range)}
      </p>
    </article>
  );
}

function HeartPlot({ data, end }: { data: MetricObservationContract[]; end: number }) {
  const hour = 3600000;
  const samples = data.filter((item) => Date.parse(item.observedAt) > end - hour);
  return (
    <svg
      className="pulse"
      viewBox="0 0 240 60"
      role="img"
      aria-label="Heart rate during the hour ending at the latest sample"
    >
      <title>Last recorded hour · beats per minute</title>
      {samples.map(({ observedAt, value }) => {
        if (value.state !== "observed" || typeof value.value !== "number") return null;
        const x = 238 - ((end - Date.parse(observedAt)) / hour) * 236;
        return (
          <line key={observedAt} x1={x} x2={x} y1={59} y2={59 - value.value / 5}>
            <title>
              {new Date(observedAt).toLocaleTimeString()} · {value.value} bpm
            </title>
          </line>
        );
      })}
    </svg>
  );
}

function heartRateAbsence(
  coverage: CoverageResponseContract | "error" | undefined,
  range: DayRange,
) {
  if (coverage === undefined) return "Checking whether this stream was fetched…";
  if (coverage === "error") {
    return "Coverage could not be read, so not fetched and fetched-empty cannot be told apart.";
  }
  const isFetched = (item: CoverageIntervalContract) =>
    item.state === "fetched_present" || item.state === "fetched_empty";
  if (coverage.intervals.some(isFetched)) {
    // Only successful fetches count; failed, unsupported, or unrecorded time is not "fetched".
    const read = newestCompleteCoverage(coverage, range);
    const [summary] = summarizeCoverage(read.intervals.filter(isFetched), read.range, [
      "heart_rate",
    ]);
    const fetchedMs =
      Date.parse(read.range.endAt) -
      Date.parse(read.range.startAt) -
      (summary?.uncoveredMilliseconds ?? 0);
    if (!read.truncated && fetchedMs >= Date.parse(range.endAt) - Date.parse(range.startAt)) {
      return "Fetched for the whole last seven days, but no heart-rate samples were recorded.";
    }
    // Rounding never turns a partial fetch into a claim about the whole week.
    const days = Math.min(6, Math.round(fetchedMs / dayMs));
    const single = fetchedMs < dayMs || days === 1;
    const span = fetchedMs < dayMs ? "less than a day" : `about ${days} ${single ? "day" : "days"}`;
    if (read.truncated) {
      return fetchedMs < dayMs
        ? "Part of the last seven days was fetched, with no heart-rate samples; coverage was too large to read in full."
        : `At least ${span} of the last seven days ${single ? "was" : "were"} fetched, with no heart-rate samples; coverage was too large to read in full.`;
    }
    return `Only ${span} of the last seven days ${single ? "was" : "were"} fetched, and ${single ? "it holds" : "they hold"} no heart-rate samples; the rest has no successful fetch.`;
  }
  if (coverage.intervals.some((item) => item.state === "failed")) {
    return "Fetching this stream failed; no samples are stored for the last seven days.";
  }
  return "This stream has not been fetched for the last seven days.";
}

export function MetricCard({
  label,
  data,
  range,
  status = "ready",
}: {
  label: "Steps" | "Sleep";
  data: MetricObservationContract[] | undefined;
  range: DayRange;
  status?: "loading" | "error" | "ready";
}) {
  const latest = latestObserved(data);
  const display = observedDisplay(latest);
  const value = latest?.value.state === "observed" ? latest.value.value : null;
  const minutes = label === "Sleep" && typeof value === "number" ? value : null;
  const caption = latest
    ? `Last observed ${new Date(latest.observedAt).toLocaleDateString()}`
    : status === "loading"
      ? "Reading observations…"
      : status === "error"
        ? "Could not read observations."
        : "Not fetched or not provided";
  return (
    <article className="panel metric-card" data-metric={label}>
      <span className="kicker">{label}</span>
      <div className="reading">
        {minutes !== null ? (
          <>
            <strong>{Math.floor(minutes / 60)}</strong>
            <span>h</span>
            <strong>{minutes % 60}</strong>
            <span>min</span>
          </>
        ) : (
          <>
            <strong>{value?.toLocaleString() ?? display.value}</strong>
            <span>{display.unit}</span>
          </>
        )}
      </div>
      <MiniBars data={data} range={range} />
      <p>{caption}</p>
    </article>
  );
}

export function ArchiveCard({ counts }: { counts: HealthStatusContract["counts"] | undefined }) {
  return (
    <article className="panel archive-card">
      <span className="kicker">Local archive</span>
      <strong>{(counts?.metrics ?? 0).toLocaleString()}</strong>
      <span>stored metric points</span>
      <p>
        Observed values and missing markers alike. {counts?.rawRecords ?? 0} raw provenance records
        retained locally
      </p>
    </article>
  );
}
