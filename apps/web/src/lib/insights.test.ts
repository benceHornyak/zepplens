import { expect, test } from "bun:test";
import type { MetricObservationContract, Workout } from "@zepplens/contracts";
import { workoutPoster, yearPoster } from "../components/ShareCards";
import { baseline, baselineRange, yearRange, yearSummary } from "./insights";

test("baseline uses the last observation on each finished day and counts real zeroes", () => {
  const now = new Date(2026, 1, 7, 10);
  const range = baselineRange(now);
  function observation(days: number, value: number, hour = 9): MetricObservationContract {
    return {
      metricKey: "steps",
      observedAt: new Date(2026, 1, 7 - days, hour).toISOString(),
      unit: "count",
      value: { state: "observed", value },
    };
  }
  const data = Array.from({ length: 35 }, (_, i) => observation(i + 1, i < 7 ? 0 : 100));
  data.push(observation(1, 45, 8), observation(0, 90));
  expect(baseline(data, range)).toEqual({
    current: 0,
    prior: 100,
    delta: -100,
    currentDays: 7,
    priorDays: 28,
  });
  expect(baseline(data.slice(0, 19), range).delta).toBeNull();
});
test("local calendar bounds and share data omit sensitive workout fields", () => {
  const now = new Date(2026, 6, 6);
  expect(yearRange(2024, now).endAt).toBe(new Date(2025, 0, 1).toISOString());
  expect(yearRange(2026, now).endAt).toBe(now.toISOString());
  const w = {
    id: "private-id",
    startedAt: now.toISOString(),
    sport: "1",
    durationSeconds: 1800,
    distanceMeters: 5000,
    ascentMeters: 20,
    averageHeartRate: 177,
  } as Workout;
  const summary = yearSummary([w, { ...w, distanceMeters: null }]);
  expect(summary.days.size).toBe(1);
  expect(summary.meters).toBe(5000);
  expect(yearSummary([{ ...w, distanceMeters: null }]).meters).toBeNull();
  const cards = JSON.stringify([yearPoster(2026, summary), workoutPoster(w)]);
  expect(cards).not.toContain("private-id");
  expect(cards).not.toContain("177");
  expect(cards).not.toContain(w.startedAt);
});
