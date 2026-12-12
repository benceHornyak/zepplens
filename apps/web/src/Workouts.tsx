import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { Workout, WorkoutPage } from "@zepplens/contracts";
import { type ReactNode, useContext, useMemo, useState } from "react";
import { ApiError } from "./api";
import { useHistoryRange } from "./components/RangeControl";
import { ShareWorkout } from "./components/ShareCards";
import { ArchiveClock } from "./lib/archive-clock";
import type { DayRange } from "./lib/time";
import {
  emptyFilter,
  fetchWorkoutRange,
  filterWorkouts,
  formatDuration,
  mergeWorkouts,
  pace,
  sportLabel,
  type WorkoutFilter,
  workoutRecords,
  workoutSource,
} from "./lib/workout-history";

/** What the page can honestly say about coverage; null when the whole range was fetched. */
export function workoutCoverageCopy(
  page: Pick<WorkoutPage, "fetchedUntil" | "state">,
  endAt: string,
): string | null {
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

const none: readonly Workout[] = [];
const pageSize = 20;

export function WorkoutsPage({
  importedWorkouts = none,
}: {
  importedWorkouts?: readonly Workout[];
}) {
  const { range, heading, controls, all } = useHistoryRange(30, "Workout date range", true);
  return (
    <Workouts
      key={heading}
      all={!!all}
      importedWorkouts={importedWorkouts}
      heading={heading}
      controls={controls}
      range={range}
    />
  );
}

export function Workouts({
  range,
  heading = "Last 30 days",
  all = false,
  controls,
  importedWorkouts = none,
}: {
  range: DayRange;
  heading?: string;
  all?: boolean;
  controls?: ReactNode;
  importedWorkouts?: readonly Workout[];
}) {
  const { bounds } = useContext(ArchiveClock);
  const startAt = all ? (bounds?.startAt ?? "2010-01-01T00:00:00.000Z") : range.startAt;
  const query = useQuery({
    queryKey: ["workouts", startAt, range.endAt],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => fetchWorkoutRange({ startAt, endAt: range.endAt }, signal),
    retry: (failureCount, error) =>
      !(error instanceof ApiError && error.status === 401) && failureCount < 1,
    staleTime: 60_000,
  });
  const items = useMemo(
    () => mergeWorkouts(query.data?.items ?? none, importedWorkouts, range),
    [query.data, importedWorkouts, range],
  );
  const coverage = query.data?.coverage;
  const notice = coverage
    ? workoutCoverageCopy(coverage, range.endAt)
    : query.data?.through && query.data.through === bounds?.endAt
      ? `Fetched through ${new Date(query.data.through).toLocaleString()}.`
      : query.data?.incomplete
        ? "Parts of this range have not been fetched yet, so this list may be incomplete."
        : items.length
          ? null
          : "No workouts in this range.";

  return (
    <section aria-labelledby="workouts-title" className="page-stack">
      <div className="section-heading">
        <div className="page-title">
          <span className="kicker">Local sessions</span>
          <h1 id="workouts-title">Workout archive</h1>
          <p>{heading} · Local time</p>
        </div>
        {controls}
      </div>
      {query.isPending && <p role="status">Reading workouts…</p>}
      {query.isError && (
        <div className="error-state" role="alert">
          <strong>Could not read synced workouts.</strong>
          <button className="text-button" onClick={() => void query.refetch()} type="button">
            Retry
          </button>
        </div>
      )}
      {query.data && notice && (
        <p className="workout-notice" role="note">
          {importedWorkouts.length ? "Zepp sync · " : null}
          {notice}
        </p>
      )}
      {items.length > 0 && <Explorer items={items} />}
      {importedWorkouts.length > 0 && items.every((w) => workoutSource(w) === "Zepp sync") && (
        <p>
          Imported sessions fall outside this selection or are already in your archive.
          {heading !== "All years" && " Choose All years to look further back."}
        </p>
      )}
    </section>
  );
}

function Explorer({ items }: { items: Workout[] }) {
  const [filter, setFilter] = useState<WorkoutFilter>(emptyFilter);
  const [page, setPage] = useState(0);
  const sports = useMemo(() => [...new Set(items.map((w) => sportLabel(w.sport)))].sort(), [items]);
  const sources = useMemo(() => [...new Set(items.map(workoutSource))].sort(), [items]);
  const filtered = useMemo(() => filterWorkouts(items, filter), [items, filter]);
  const pages = Math.ceil(filtered.length / pageSize);
  const current = Math.max(0, Math.min(page, pages - 1));
  const rows = filtered.slice(current * pageSize, (current + 1) * pageSize);
  const invalid =
    Number(filter.minKm) < 0 ||
    Number(filter.maxKm) < 0 ||
    (filter.maxKm !== "" && Number(filter.maxKm) < Number(filter.minKm));
  function update(patch: Partial<WorkoutFilter>) {
    setFilter({ ...filter, ...patch });
    setPage(0);
  }
  return (
    <>
      <div className="workout-filters">
        <label>
          Search
          <input
            type="search"
            placeholder="Sport or YYYY-MM-DD"
            value={filter.search}
            onChange={(e) => update({ search: e.target.value })}
          />
        </label>
        <label>
          Sport
          <select value={filter.sport} onChange={(e) => update({ sport: e.target.value })}>
            <option value="">All sports</option>
            {sports.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        {sources.length > 1 && (
          <label>
            Source
            <select value={filter.source} onChange={(e) => update({ source: e.target.value })}>
              <option value="">All sources</option>
              {sources.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
        )}
        <label>
          Min km
          <input
            type="number"
            step="any"
            min={0}
            placeholder="Any"
            value={filter.minKm}
            onChange={(e) => update({ minKm: e.target.value })}
          />
        </label>
        <label>
          Max km
          <input
            type="number"
            step="any"
            min={0}
            placeholder="Any"
            value={filter.maxKm}
            onChange={(e) => update({ maxKm: e.target.value })}
          />
        </label>
        <button className="text-button" type="button" onClick={() => update(emptyFilter)}>
          Reset filters
        </button>
      </div>
      {invalid ? (
        <p role="alert">Use positive distances with the minimum at or below the maximum.</p>
      ) : (
        <>
          <div className="results-meta">
            <strong role="status">
              {filtered.length} of {items.length} sessions
            </strong>
            <span>
              {filtered.length ? "Newest first" : "Try a different sport, distance or search."}
            </span>
          </div>
          <Records items={filtered} />
          <div className="workout-grid">
            {rows.map((w) => (
              <WorkoutCard key={w.id} workout={w} />
            ))}
          </div>
          {pages > 1 && (
            <nav aria-label="Workout pages" className="workout-pagination">
              <button
                className="text-button"
                disabled={!current}
                onClick={() => setPage(current - 1)}
                type="button"
              >
                Previous
              </button>
              <span>
                Page {current + 1} of {pages}
              </span>
              <button
                className="text-button"
                disabled={current + 1 >= pages}
                onClick={() => setPage(current + 1)}
                type="button"
              >
                Next
              </button>
            </nav>
          )}
        </>
      )}
    </>
  );
}

function Records({ items }: { items: Workout[] }) {
  const { longest, fastest5, fastest10, climb } = useMemo(() => workoutRecords(items), [items]);
  if (!longest && !climb) return null;
  return (
    <section className="workout-records" aria-label="Personal records for this selection">
      <strong className="kicker">Personal records · current selection</strong>
      <div className="record-list">
        {longest && <RecordValue label="Longest run" session={longest} value={distance(longest)} />}
        {fastest5 && (
          <RecordValue
            label="Fastest 5K"
            session={fastest5}
            value={formatDuration(fastest5.durationSeconds)}
          />
        )}
        {fastest10 && (
          <RecordValue
            label="Fastest 10K"
            session={fastest10}
            value={formatDuration(fastest10.durationSeconds)}
          />
        )}
        {climb && (
          <RecordValue label="Most ascent" session={climb} value={`${climb.ascentMeters} m`} />
        )}
      </div>
      {(fastest5 || fastest10) && (
        <small>
          5K and 10K times use complete runs up to 2% over the target distance. No splits are
          estimated.
        </small>
      )}
    </section>
  );
}

function RecordValue({
  label,
  value,
  session,
}: {
  label: string;
  value: string;
  session: Workout;
}) {
  return (
    <div>
      <span>{label}</span>
      <strong>{value}</strong>
      <time dateTime={session.startedAt}>{new Date(session.startedAt).toLocaleDateString()}</time>
    </div>
  );
}

function distance(w: Workout) {
  return w.distanceMeters === null
    ? "Distance not provided"
    : `${(w.distanceMeters / 1000).toFixed(2)} km`;
}

function WorkoutCard({ workout: w }: { workout: Workout }) {
  const source = workoutSource(w);
  const rate = pace(w);
  return (
    <article className="panel workout-card">
      <span className="kicker">{sportLabel(w.sport)}</span>
      <h2>{distance(w)}</h2>
      <time dateTime={w.startedAt}>{new Date(w.startedAt).toLocaleString()}</time>
      <p>
        {formatDuration(w.durationSeconds)}
        {rate && ` · ${rate}`}
        {w.averageHeartRate !== null && ` · ${w.averageHeartRate} bpm`}
      </p>
      <details>
        <summary>Workout details</summary>
        <dl>
          <dt>Source</dt>
          <dd>{source}</dd>
          <dt>Sport</dt>
          <dd>{/^\d+$/.test(w.sport) ? `Sport code ${w.sport}` : w.sport}</dd>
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
            {w.detailHeartRate.maximumBpm} bpm across {w.detailHeartRate.encodedPoints} encoded
            measurement points.
          </p>
        )}
        <p>
          {source !== "Zepp sync"
            ? "Imported summary."
            : w.detailState === "fetched"
              ? "Summary and recorded heart-rate detail only. Precise routes and other encoded channels are excluded."
              : "Detail endpoint unavailable; summary only."}
        </p>
      </details>
      <ShareWorkout workout={w} />
    </article>
  );
}

function measurement(value: number | null, unit: string) {
  return value === null ? "Not provided" : `${value} ${unit}`;
}
