import { useQueries, useQuery } from "@tanstack/react-query";
import type { Workout } from "@zepplens/contracts";
import { useContext, useMemo, useState } from "react";
import { LocalAssistant } from "../components/LocalAssistant";
import { ShareWorkout, ShareYear } from "../components/ShareCards";
import { ArchiveClock, useArchiveNow } from "../lib/archive-clock";
import {
  baseline,
  baselineRange,
  comparisons,
  type YearSummary,
  yearRange,
  yearSummary,
} from "../lib/insights";
import { localDate } from "../lib/time";
import {
  fetchWorkoutRange,
  formatDuration,
  mergeWorkouts,
  sportLabel,
} from "../lib/workout-history";
import { metricQueryOptions } from "../queries";
import "./insights.css";

const format = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const show = (n: number | null) => (n === null ? "—" : format.format(n));
const months = Array.from({ length: 12 }, (_, i) => i);
const dayNumbers = Array.from({ length: 31 }, (_, i) => i + 1);
const empty: readonly Workout[] = [];

function Heatmap({ summary, year, now }: { summary: YearSummary; year: number; now: Date }) {
  const [selected, setSelected] = useState("");
  const day = selected || summary.days.keys().next().value || localDate(new Date(year, 0, 1));
  const selectedWorkouts = summary.days.get(day) ?? empty;
  const today = localDate(now);
  return (
    <>
      <div className="calendar-scroll">
        <div className="year-matrix">
          <div className="month" aria-hidden="true">
            <span />
            {dayNumbers.map((d) => (
              <span key={d}>{d === 1 || d % 5 === 0 ? d : ""}</span>
            ))}
          </div>
          {months.map((m) => {
            const name = new Date(year, m, 1).toLocaleDateString(undefined, { month: "short" });
            const count = new Date(year, m + 1, 0).getDate();
            return (
              <div key={m} className="month">
                <span>{name}</span>
                {dayNumbers.slice(0, count).map((d) => {
                  const key = localDate(new Date(year, m, d));
                  const rows = summary.days.get(key);
                  const minutes = Math.round(
                    (rows ?? empty).reduce((s, w) => s + w.durationSeconds, 0) / 60,
                  );
                  const title =
                    key +
                    " · " +
                    (rows
                      ? `${minutes} min · ${rows.length} workouts`
                      : key > today
                        ? "Future date"
                        : "No recorded workouts");
                  return (
                    <button
                      type="button"
                      key={key}
                      disabled={key > today}
                      title={title}
                      aria-label={title}
                      aria-pressed={day === key}
                      tabIndex={day === key ? 0 : -1}
                      onKeyDown={(event) => {
                        const offset = {
                          ArrowLeft: -1,
                          ArrowRight: 1,
                          ArrowUp: -31,
                          ArrowDown: 31,
                        }[event.key];
                        if (!offset) return;
                        event.preventDefault();
                        const target =
                          Math.abs(offset) === 31
                            ? new Date(
                                year,
                                m + Math.sign(offset),
                                Math.min(d, new Date(year, m + Math.sign(offset) + 1, 0).getDate()),
                              )
                            : new Date(year, m, d + offset);
                        const next = localDate(target);
                        if (next <= today && target.getFullYear() === year) {
                          setSelected(next);
                          document
                            .querySelector<HTMLButtonElement>(`[data-day="${next}"]`)
                            ?.focus();
                        }
                      }}
                      data-day={key}
                      data-level={
                        !rows ? 0 : minutes < 20 ? 1 : minutes < 45 ? 2 : minutes < 75 ? 3 : 4
                      }
                      onClick={() => setSelected(key)}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
      <div className="heat-key">
        Recorded minutes{" "}
        {["None", "<20", "20–44", "45–74", "75+"].map((label, i) => (
          <span key={label}>
            <i data-level={i} />
            {label}
          </span>
        ))}
      </div>
      <div className="day-readout" aria-live="polite">
        <strong>
          {new Date(`${day}T12:00:00`).toLocaleDateString(undefined, {
            weekday: "short",
            day: "numeric",
            month: "long",
          })}
        </strong>
        {!selectedWorkouts.length && <span>No recorded workouts</span>}
        {selectedWorkouts.map((w) => (
          <div key={w.id}>
            <span>
              {sportLabel(w.sport)} · {formatDuration(w.durationSeconds)}
              {w.distanceMeters === null ? "" : ` · ${show(w.distanceMeters / 1000)} km`}
            </span>
            <ShareWorkout workout={w} />
          </div>
        ))}
      </div>
    </>
  );
}

export function Insights({
  importedWorkouts = empty,
  local = false,
}: {
  importedWorkouts?: readonly Workout[];
  local?: boolean;
}) {
  const now = useArchiveNow();
  const { bounds } = useContext(ArchiveClock);
  const currentYear = now.getFullYear();
  const [selectedYear, setYear] = useState<number>();
  const year = selectedYear ?? currentYear;
  const range = useMemo(() => yearRange(year, now), [year, now]);
  const period = useMemo(() => baselineRange(now), [now]);
  const workouts = useQuery({
    queryKey: ["workouts", range.startAt, range.endAt],
    queryFn: ({ signal }) => fetchWorkoutRange(range, signal),
    retry: false,
  });
  const summary = useMemo(
    () => yearSummary(mergeWorkouts(workouts.data?.items ?? empty, importedWorkouts, range)),
    [workouts.data, importedWorkouts, range],
  );
  const queries = useQueries({
    queries: comparisons.map((item) => metricQueryOptions(item.key, period)),
  });
  const rows = comparisons.map((item, index) => {
    const query = queries[index];
    const values = baseline(query?.data?.observations ?? [], period);
    return { ...item, ...values, unavailable: query?.isError || query?.data?.truncated };
  });
  const through = workouts.data?.through;
  const recent = through && through === bounds?.endAt && year === currentYear;
  const incomplete = workouts.isError || (workouts.data?.incomplete && !recent);
  const freshness = recent ? `Zepp synced through ${new Date(through).toLocaleString()}` : "";
  const recap = [
    `${year} recorded workouts (including local imports if present)${incomplete ? ", incomplete coverage" : ""}: ${summary.count} sessions, ${summary.days.size} active days, ${Math.round(summary.seconds / 60)} minutes, ${summary.meters === null ? "unknown distance" : `${show(summary.meters / 1000)} km with distance recorded for ${summary.distances} sessions`}.`,
    ...(freshness ? [freshness] : []),
    "Recent daily averages, last 7 complete calendar days vs preceding 28. Missing days excluded.",
    ...rows.map((r) =>
      r.unavailable || r.delta === null
        ? `${r.label}: insufficient data`
        : `${r.label} (${r.unit}): ${show(r.current)} over ${r.currentDays}/7 days vs ${show(r.prior)} over ${r.priorDays}/28 days.`,
    ),
  ].join("\n");
  return (
    <div className="page-stack insights">
      <div className="year-title">
        <div className="page-title">
          <span className="kicker">Activity calendar</span>
          <h1>Your year in motion</h1>
        </div>
        <select
          aria-label="Calendar year"
          value={year}
          onChange={(event) => setYear(Number(event.target.value))}
        >
          {Array.from({ length: currentYear - 1969 }, (_, i) => currentYear - i).map((option) => (
            <option key={option}>{option}</option>
          ))}
        </select>
      </div>
      <section className="panel year-panel">
        {workouts.isPending ? (
          <p role="status">Reading sessions…</p>
        ) : (
          <>
            <div className="year-stats">
              <div>
                <strong>{summary.days.size}</strong>active days
              </div>
              <div>
                <strong>{summary.count}</strong>workouts
              </div>
              <div>
                <strong>{show(summary.seconds / 3600)}</strong>hours
              </div>
              <div>
                <strong>{show(summary.meters === null ? null : summary.meters / 1000)}</strong>known
                km
              </div>
              {summary.count > 0 && <ShareYear year={year} summary={summary} />}
            </div>
            <Heatmap year={year} key={year} now={now} summary={summary} />
            {workouts.isError ? (
              <p role="alert">
                Couldn’t load synced workouts.{" "}
                <button className="text-button" type="button" onClick={() => workouts.refetch()}>
                  Retry
                </button>
              </p>
            ) : recent ? (
              <p>{freshness}</p>
            ) : (
              incomplete && <p>Some dates haven’t synced. Blank days may still have workouts.</p>
            )}
            {summary.distances < summary.count && (
              <p>
                Distance recorded for {summary.distances} of {summary.count} workouts.
              </p>
            )}
          </>
        )}
      </section>
      <section className="panel year-panel">
        <span className="kicker">Personal baseline · Today excluded</span>
        <h2>This week vs. your usual</h2>
        <p>
          Daily averages for the last 7 days and the preceding 28. A comparison needs at least 4 and
          14 recorded days respectively.
        </p>
        <div className="baseline-row baseline-head">
          <span>Metric</span>
          <span>7 days</span>
          <span>28 days</span>
          <span>Change</span>
        </div>
        {rows.map((r, i) => (
          <div className="baseline-row" key={r.key}>
            <strong>
              {r.label}
              <small>{r.unit}</small>
            </strong>
            {queries[i]?.isPending || r.unavailable ? (
              <span className="baseline-note">
                {r.unavailable ? "Data unavailable" : "Loading…"}
              </span>
            ) : (
              <>
                <span>
                  {show(r.current)}
                  <small>{r.currentDays}/7 days</small>
                </span>
                <span>
                  {show(r.prior)}
                  <small>{r.priorDays}/28 days</small>
                </span>
                <b>{r.delta === null ? "—" : (r.delta > 0 ? "+" : "") + show(r.delta)}</b>
              </>
            )}
          </div>
        ))}
      </section>
      {local && !workouts.isPending && !queries.some((q) => q.isPending) && (
        <LocalAssistant key={recap} summary={recap} />
      )}
    </div>
  );
}
