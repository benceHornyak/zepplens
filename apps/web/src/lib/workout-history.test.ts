import { describe, expect, test } from "bun:test";
import { maxQueryRangeMilliseconds, type Workout, type WorkoutQuery } from "@zepplens/contracts";
import { calendarRange } from "../components/RangeControl";
import {
  emptyFilter,
  fetchWorkoutRange,
  filterWorkouts,
  formatDuration,
  mergeWorkouts,
  pace,
  sportLabel,
  workoutRecords,
} from "./workout-history";

function workout(id: string, km: number | null, seconds = 1800, sport = "1"): Workout {
  return {
    id,
    sport,
    startedAt: "2022-05-01T10:00:00.000Z",
    endedAt: "2022-05-01T11:00:00.000Z",
    durationSeconds: seconds,
    distanceMeters: km === null ? null : km * 1000,
    averageHeartRate: null,
    maximumHeartRate: null,
    ascentMeters: null,
    descentMeters: null,
    caloriesKcal: null,
    detailState: "unsupported",
    detailHeartRate: null,
  };
}
const range = { startAt: "2021-01-01T00:00:00.000Z", endAt: "2023-01-01T00:00:00.000Z" };

describe("workout history", () => {
  test("reads every page in bounded, adjacent windows and flags earlier coverage gaps", async () => {
    const requests: WorkoutQuery[] = [];
    const result = await fetchWorkoutRange(range, undefined, async (input) => {
      requests.push(input);
      const older = input.startAt === range.startAt;
      return {
        state: "fetched_present",
        fetchedUntil: older ? null : input.endAt,
        items: [workout(String(requests.length), 10)],
        nextOffset: !older && !input.offset ? 100 : null,
      };
    });
    expect(requests.map((r) => r.offset)).toEqual([0, 100, 0]);
    expect(requests[0]?.endAt).toBe(range.endAt);
    expect(requests[0]?.startAt).toBe(requests[2]?.endAt);
    expect(requests[2]?.startAt).toBe(range.startAt);
    for (const request of requests)
      expect(Date.parse(request.endAt) - Date.parse(request.startAt)).toBeLessThanOrEqual(
        maxQueryRangeMilliseconds,
      );
    expect(result.incomplete).toBe(true);
    expect(result.items.length).toBe(3);
  });
  test("stops on cancellation and rejects pagination loops", async () => {
    const abort = new AbortController();
    abort.abort();
    await expect(fetchWorkoutRange(range, abort.signal)).rejects.toThrow();
    await expect(
      fetchWorkoutRange(range, undefined, async () => ({
        state: "not_fetched",
        fetchedUntil: null,
        items: [],
        nextOffset: 0,
      })),
    ).rejects.toThrow("Invalid workout page");
  });
  test("keeps local dates inclusive and rejects invalid or future bounds", () => {
    const today = new Date(2026, 1, 1);
    expect(calendarRange("2024-02-29", "2024-02-29", today)).toEqual({
      startAt: new Date(2024, 1, 29).toISOString(),
      endAt: new Date(2024, 2, 1).toISOString(),
    });
    for (const date of ["2024-03-31", "2024-10-27"]) {
      const day = calendarRange(date, date, today);
      const localStart = new Date(`${date}T00:00:00`);
      expect(day?.startAt).toBe(localStart.toISOString());
      localStart.setDate(localStart.getDate() + 1);
      expect(day?.endAt).toBe(localStart.toISOString());
    }
    expect(calendarRange("2024-02-30", "2024-02-30", today)).toBeNull();
    expect(calendarRange("2024-02-29", "2024-02-28", today)).toBeNull();
    expect(calendarRange("2027-01-01", "2027-01-01", today)).toBeNull();
  });
  test("filters by inclusive distance, sport and source without treating unknown distance as zero", () => {
    const ride = workout("1", 20, 2500, "9");
    const run = { ...workout("2", 10), source: "GPX" };
    const items = [ride, run, workout("3", null)];
    expect(
      filterWorkouts(items, {
        ...emptyFilter,
        minKm: "10",
        maxKm: "10",
        sport: "Running",
        search: "RUN",
        source: "GPX",
      }),
    ).toEqual([run]);
    expect(filterWorkouts(items, { ...emptyFilter, maxKm: "20" })).toEqual([ride, run]);
    expect(filterWorkouts(items, { ...emptyFilter, search: "Cycling" })).toEqual([ride]);
    expect(sportLabel("789")).toBe("Sport 789");
  });
  test("reports full efforts only and respects missing values", () => {
    const run = workout("1", 5, 1500);
    const longer = workout("2", 12, 3100);
    const ride = { ...workout("3", 10, 650, "9"), ascentMeters: 300 };
    const near = workout("4", 10.05, 3300);
    const items = [run, longer, ride, near, workout("5", 5, 0), workout("6", 5.5, 1200)];
    expect(workoutRecords(items)).toEqual({
      longest: longer,
      fastest5: run,
      fastest10: near,
      climb: ride,
    });
    expect(pace(run)).toBe("5:00 /km");
    expect(pace(workout("7", null))).toBeNull();
    expect(formatDuration(3599.8)).toBe("1:00:00");
  });
  test("merges imported sessions by ID and excludes records outside the selected dates", () => {
    const run = workout("a", 10);
    const second = { ...workout("b", 20, 1800, "9"), source: "GPX" };
    const imported = [
      { ...run, source: "TCX" },
      { ...run, id: "resampled", startedAt: "2022-05-01T10:00:00.941Z", source: "Zepp export" },
      second,
      { ...second, id: "copy", source: "TCX" },
      { ...workout("c", 5), startedAt: range.endAt },
    ];
    expect(mergeWorkouts([run], imported, range)).toEqual([run, second]);
  });
});

test("a gap inside the archive cannot be mistaken for the unsynced tail", async () => {
  const last = "2022-12-31T23:55:00.000Z";
  for (const gap of [true, false]) {
    const result = await fetchWorkoutRange(range, undefined, async (input) => ({
      items: [],
      nextOffset: null,
      state: "partially_fetched",
      fetchedUntil: input.endAt === range.endAt ? last : gap ? null : input.endAt,
    }));
    expect(result.incomplete).toBe(true);
    expect(result.through).toBe(gap ? null : last);
  }
});

test("unknown sport matching prefers the archive and keeps distinct efforts", () => {
  const archived = workout("a", 5, 1800, "6");
  const imported = { ...workout("b", 5, 1800, "Walking"), source: "Apple Health" };
  const other = { ...workout("c", 6, 1800, "Other"), source: "GPX" };
  expect(mergeWorkouts([archived], [imported, other], range)).toEqual([archived, other]);
  expect(
    mergeWorkouts([], [imported, { ...other, sport: "Cycling", distanceMeters: 5000 }], range),
  ).toHaveLength(2);
});
