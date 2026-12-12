import { useQuery } from "@tanstack/react-query";
import type { WorkoutPage } from "@zepplens/contracts";
import { useMemo, useState } from "react";
import { ApiError, fetchWorkouts } from "./api";
import { RangeControl } from "./components/RangeControl";
import { type DayRange, type RangeDays, rangeHeading, recentRange } from "./lib/time";

/** What the page can honestly say about coverage; null when the whole range was fetched. */
export function workoutCoverageCopy(page: WorkoutPage, endAt: string): string | null {
  const until = page.fetchedUntil && new Date(page.fetchedUntil).toLocaleString();
  if (page.state === "not_fetched") return "This entire range has not been fetched yet.";
  if (page.state === "fetched_empty") return "No workouts in this range.";
  if (page.state === "partially_fetched")
    return `No workouts through ${until}. Anything later has not been fetched yet.`;
  if (page.fetchedUntil === endAt) return null;
  return until
    ? `Fetched through ${until}. Anything later has not been fetched yet.`
    : "Parts of this range have not been fetched yet, so this list may be incomplete.";
}

export function WorkoutsPage() {
  const [days, setDays] = useState<RangeDays>(30);
  const range = useMemo(() => recentRange(days), [days]);
  return <Workouts days={days} onDaysChange={setDays} range={range} />;
}

export function Workouts({
  range,
  days = 30,
  onDaysChange,
}: {
  range: DayRange;
  days?: RangeDays;
  onDaysChange?: ((days: RangeDays) => void) | undefined;
}) {
  const [offset, setOffset] = useState(0);
  const query = useQuery({
    queryKey: ["workouts", range.startAt, range.endAt, offset],
    queryFn: () => fetchWorkouts({ ...range, limit: 20, offset }),
    retry: (failureCount, error) =>
      !(error instanceof ApiError && error.status === 401) && failureCount < 1,
    staleTime: 60000,
  });
  const coverageCopy = query.data ? workoutCoverageCopy(query.data, range.endAt) : null;

  const handleDaysChange = (next: RangeDays) => {
    setOffset(0);
    onDaysChange?.(next);
  };

  return (
    <section aria-labelledby="workouts-title" className="page-stack">
      <div className="section-heading">
        <div className="page-title">
          <span className="kicker">Local sessions</span>
          <h1 id="workouts-title">Workout archive</h1>
          <p>
            {`${rangeHeading(days)}. Source summaries, without precise routes. Times use your browser’s local timezone.`}
          </p>
        </div>
        {onDaysChange && (
          <RangeControl label="Workout date range" onChange={handleDaysChange} value={days} />
        )}
      </div>
      {query.isPending ? (
        <p role="status">Loading workouts…</p>
      ) : query.isError ? (
        <div className="error-state" role="alert">
          <strong>Could not read workouts.</strong>
          <button className="text-button" onClick={() => void query.refetch()} type="button">
            Retry
          </button>
        </div>
      ) : (
        <>
          {coverageCopy && <p>{coverageCopy}</p>}
          <div className="workout-grid">
            {query.data.items.map((w) => (
              <article className="panel metric-card" key={w.id}>
                <h2>{new Date(w.startedAt).toLocaleDateString()}</h2>
                <p>
                  Sport code {w.sport} · {new Date(w.startedAt).toLocaleTimeString()}
                </p>
                <p>
                  {Math.round(w.durationSeconds / 60)} min ·{" "}
                  {w.distanceMeters === null
                    ? "Distance not provided"
                    : `${(w.distanceMeters / 1000).toFixed(2)} km`}
                </p>
                <details>
                  <summary>Workout details</summary>
                  <dl>
                    <dt>Energy</dt>
                    <dd>{measurement(w.caloriesKcal, "kcal")}</dd>
                    <dt>Average heart rate</dt>
                    <dd>{measurement(w.averageHeartRate, "bpm")}</dd>
                    <dt>Maximum heart rate</dt>
                    <dd>{measurement(w.maximumHeartRate, "bpm")}</dd>
                    <dt>Ascent / descent</dt>
                    <dd>
                      {measurement(w.ascentMeters, "m")} / {measurement(w.descentMeters, "m")}
                    </dd>
                  </dl>
                  {w.detailHeartRate && (
                    <p>
                      Recorded heart-rate detail: {w.detailHeartRate.minimumBpm}–
                      {w.detailHeartRate.maximumBpm} bpm across {w.detailHeartRate.encodedPoints}{" "}
                      encoded measurement points.
                    </p>
                  )}
                  <p>
                    {w.detailState === "fetched"
                      ? "Summary and recorded heart-rate detail only. Precise routes and other encoded channels are excluded."
                      : "Detail endpoint unavailable; summary only."}
                  </p>
                </details>
              </article>
            ))}
          </div>
          <nav aria-label="Workout pages" className="workout-pagination">
            <button
              className="text-button"
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - 20))}
              type="button"
            >
              Previous
            </button>
            <button
              className="text-button"
              disabled={query.data.nextOffset === null}
              onClick={() => setOffset(query.data.nextOffset ?? offset)}
              type="button"
            >
              Next
            </button>
          </nav>
        </>
      )}
    </section>
  );
}

function measurement(value: number | null, unit: string) {
  return value === null ? "Not provided" : `${value} ${unit}`;
}
