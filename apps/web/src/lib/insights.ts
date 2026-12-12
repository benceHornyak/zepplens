import type { MetricObservationContract, Workout } from "@zepplens/contracts";
import { localDate } from "./time";

export function yearRange(year: number, now: Date) {
  return {
    startAt: new Date(year, 0, 1).toISOString(),
    endAt: new Date(Math.min(+now, +new Date(year + 1, 0, 1))).toISOString(),
  };
}

export function yearSummary(workouts: readonly Workout[]) {
  const days = new Map<string, Workout[]>();
  let seconds = 0,
    meters = 0,
    distances = 0;
  for (const workout of workouts) {
    const key = localDate(new Date(workout.startedAt));
    const group = days.get(key) ?? [];
    group.push(workout);
    days.set(key, group);
    seconds += workout.durationSeconds;
    if (workout.distanceMeters !== null) {
      meters += workout.distanceMeters;
      distances++;
    }
  }
  return { days, count: workouts.length, seconds, meters: distances ? meters : null, distances };
}
export type YearSummary = ReturnType<typeof yearSummary>;

export function baselineRange(now: Date) {
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const before = (n: number) =>
    new Date(end.getFullYear(), end.getMonth(), end.getDate() - n).toISOString();
  return { startAt: before(35), splitAt: before(7), endAt: end.toISOString() };
}
export const comparisons = [
  { key: "steps", label: "Steps", unit: "steps" },
  { key: "sleep_total_minutes", label: "Sleep", unit: "min" },
  { key: "resting_heart_rate", label: "Resting heart rate", unit: "bpm" },
  { key: "hrv_ms", label: "Sleep HRV", unit: "ms" },
] as const;
export function baseline(
  data: readonly MetricObservationContract[],
  range: ReturnType<typeof baselineRange>,
) {
  // A repeated observation must not give one calendar day extra weight.
  const week = new Map<string, number>(),
    previous = new Map<string, number>();
  const ordered = [...data].sort((a, b) => a.observedAt.localeCompare(b.observedAt));
  for (const { observedAt, value } of ordered) {
    if (
      observedAt < range.startAt ||
      observedAt >= range.endAt ||
      value.state !== "observed" ||
      typeof value.value !== "number"
    )
      continue;
    (observedAt < range.splitAt ? previous : week).set(
      localDate(new Date(observedAt)),
      value.value,
    );
  }
  const mean = (map: Map<string, number>) =>
    map.size ? [...map.values()].reduce((sum, n) => sum + n, 0) / map.size : null;
  const current = mean(week),
    prior = mean(previous);
  const delta =
    week.size >= 4 && previous.size >= 14 && current !== null && prior !== null
      ? current - prior
      : null;
  return { current, prior, delta, currentDays: week.size, priorDays: previous.size };
}
