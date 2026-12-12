import { maxQueryRangeMilliseconds, type Workout, type WorkoutPage } from "@zepplens/contracts";
import { fetchWorkouts } from "../api";
import { type DayRange, localDate } from "./time";

// Zepp's exported sport numbers differ from FIT and watch-protocol enums.
// https://github.com/gesaracino/amazfit2garmin/blob/main/src/amazfit2garmin/mapper.py
const sports = new Map([
  ["1", "Running"],
  ["9", "Cycling"],
  ["16", "Bodyweight training"],
]);
export function sportLabel(sport: string) {
  return sports.get(sport) ?? (/^\d+$/.test(sport) ? `Sport ${sport}` : sport);
}

export function pace(workout: Workout): string | null {
  if (!workout.distanceMeters || !workout.durationSeconds) return null;
  const seconds = Math.round((workout.durationSeconds * 1000) / workout.distanceMeters);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} /km`;
}

export function formatDuration(seconds: number) {
  const total = Math.round(seconds);
  const hh = Math.floor(total / 3600);
  const mm = Math.floor(total / 60) % 60;
  const ss = String(total % 60).padStart(2, "0");
  return hh ? `${hh}:${String(mm).padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
}

/** Read entire half-open windows so filtered results and records span every API page. */
export async function fetchWorkoutRange(
  range: DayRange,
  signal?: AbortSignal,
  read = fetchWorkouts,
) {
  const items = new Map<string, Workout>();
  const start = Date.parse(range.startAt);
  let end = Date.parse(range.endAt);
  let incomplete = false;
  let through: string | null = null;
  let coverage: Pick<WorkoutPage, "state" | "fetchedUntil"> | undefined;
  if (!(start < end)) throw new Error("Invalid workout date range");
  const multipleWindows = end - start > maxQueryRangeMilliseconds;
  while (end > start) {
    const from = Math.max(start, end - maxQueryRangeMilliseconds);
    const startAt = new Date(from).toISOString();
    const endAt = new Date(end).toISOString();
    let offset = 0;
    for (;;) {
      signal?.throwIfAborted();
      const page = await read({ startAt, endAt, limit: 100, offset });
      if (page.fetchedUntil !== endAt) {
        if (!incomplete && endAt === range.endAt) through = page.fetchedUntil;
        if (endAt !== range.endAt) through = null;
        incomplete = true;
      }
      if (!multipleWindows && offset === 0)
        coverage = { state: page.state, fetchedUntil: page.fetchedUntil };
      for (const w of page.items) items.set(w.id, w);
      if (page.nextOffset === null) break;
      if (page.nextOffset <= offset || page.nextOffset > 100_000)
        throw new Error("Invalid workout page");
      offset = page.nextOffset;
    }
    end = from;
  }
  return { items: [...items.values()], incomplete, coverage, through };
}

export function workoutSource(w: Workout) {
  return "source" in w && typeof w.source === "string" ? w.source : "Zepp sync";
}

export function mergeWorkouts(
  archive: readonly Workout[],
  imports: readonly Workout[],
  range: DayRange,
) {
  // Prefer archived records, then imports with a known sport. A missing sport
  // is only a match when start, duration and recorded distance also agree.
  const items = new Map<string, Workout>();
  const sources = new Map<string, string>();
  const measurements = new Map<string, { source: string; unknown: boolean }>();
  function unknownSport(w: Workout) {
    const label = sportLabel(w.sport);
    return label === "Other" || label.startsWith("Sport ");
  }
  function add(w: Workout, synced: boolean) {
    const source = workoutSource(w);
    const start = w.startedAt.slice(0, 19);
    const sport = sportLabel(w.sport);
    const key = `${start}/${sport}`;
    const fingerprint =
      w.distanceMeters === null
        ? null
        : `${start}/${Math.round(w.durationSeconds)}/${Math.round(w.distanceMeters)}`;
    const unknown = unknownSport(w);
    const previous = sources.get(key);
    if (!synced && previous && previous !== source && !unknown) return;
    if (fingerprint) {
      const match = measurements.get(fingerprint);
      if (!synced && match && match.source !== source && (unknown || match.unknown)) return;
      measurements.set(fingerprint, { source, unknown });
    }
    sources.set(key, source);
    items.set(w.id, w);
  }
  for (const w of archive) add(w, true);
  for (const w of [...imports].sort((a, b) => Number(unknownSport(a)) - Number(unknownSport(b)))) {
    if (w.startedAt < range.startAt || w.startedAt >= range.endAt || items.has(w.id)) continue;
    add(w, false);
  }
  return [...items.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export interface WorkoutFilter {
  search: string;
  sport: string;
  minKm: string;
  maxKm: string;
  source: string;
}

export const emptyFilter: WorkoutFilter = {
  search: "",
  sport: "",
  minKm: "",
  maxKm: "",
  source: "",
};

export function filterWorkouts(items: readonly Workout[], filter: WorkoutFilter) {
  const term = filter.search.toLowerCase().trim();
  const min = Number(filter.minKm) * 1000;
  const max = filter.maxKm ? Number(filter.maxKm) * 1000 : Infinity;
  return items.filter((w) => {
    if (filter.sport && sportLabel(w.sport) !== filter.sport) return false;
    if (filter.source && workoutSource(w) !== filter.source) return false;
    if (filter.minKm || filter.maxKm) {
      if (w.distanceMeters === null || w.distanceMeters < min || w.distanceMeters > max)
        return false;
    }
    if (!term) return true;
    const date = new Date(w.startedAt);
    return `${sportLabel(w.sport)} ${w.sport} ${localDate(date)} ${date.toLocaleDateString()} ${workoutSource(w)}`
      .toLowerCase()
      .includes(term);
  });
}

export function workoutRecords(items: readonly Workout[]) {
  let longest: Workout | undefined;
  let fastest5: Workout | undefined;
  let fastest10: Workout | undefined;
  let climb: Workout | undefined;
  for (const w of items) {
    if ((w.ascentMeters ?? 0) > (climb?.ascentMeters ?? 0)) climb = w;
    if (sportLabel(w.sport) !== "Running" || !w.distanceMeters) continue;
    if (w.distanceMeters > (longest?.distanceMeters ?? 0)) longest = w;
    if (!w.durationSeconds) continue;
    // Whole-session times only. Never infer a split from a longer workout.
    if (
      w.distanceMeters >= 5000 &&
      w.distanceMeters <= 5100 &&
      w.durationSeconds < (fastest5?.durationSeconds ?? Infinity)
    )
      fastest5 = w;
    if (
      w.distanceMeters >= 10000 &&
      w.distanceMeters <= 10200 &&
      w.durationSeconds < (fastest10?.durationSeconds ?? Infinity)
    )
      fastest10 = w;
  }
  return { longest, fastest5, fastest10, climb };
}
