import { expect, test } from "bun:test";
import { readWorkouts } from "./sport-csv.js";

const header =
  "type,startTime,sportTime(s),maxPace(/meter),minPace(/meter),distance(m),avgPace(/meter),calories(kcal)";
const row = '1,"2026-03-01 09:00:00+0100",3600,,,10000.5,,';

test("SPORT.csv preserves local dates, sorts by instant and distinguishes missing from zero", () => {
  const workouts = readWorkouts(
    [
      `\uFEFF${header}`,
      row,
      "9,2026-03-01 08:15:00Z,71,,,0,,",
      "16,2026-03-02 01:00:00+02:00,80,,,,,",
    ].join("\r\n"),
  );
  expect(workouts.map((w) => w.meters)).toEqual([null, 0, 10000.5]);
  expect(workouts[0]?.date).toBe("2026-03-02");
  expect(workouts[2]?.seconds).toBe(3600);
});

test("SPORT.csv refuses partial results and ambiguous fields", () => {
  for (const invalid of [
    "",
    header,
    "type,startTime",
    `${header},type\n${row},1`,
    ...[
      "bad",
      row.replace("03-01", "02-30"),
      row.replace("+0100", ""),
      row.replace("3600", "-1"),
      row.replace("10000.5", "=1+1"),
      row.replace("10000.5", "NaN"),
    ].map((bad) => `${header}\n${row}\n${bad}`),
  ])
    expect(() => readWorkouts(invalid)).toThrow();
});
