import { describe, expect, test } from "bun:test";
import { ContractValidationError } from "./health-api";
import { parseWorkoutQuery } from "./workouts";

const range = "startAt=2026-09-01T00:00:00.000Z&endAt=2026-09-08T00:00:00.000Z";

describe("workout query parsing", () => {
  test("parses canonical ranges with decimal limit and offset", () => {
    expect(parseWorkoutQuery(new URLSearchParams(range))).toEqual({
      endAt: "2026-09-08T00:00:00.000Z",
      limit: 50,
      startAt: "2026-09-01T00:00:00.000Z",
    });
    expect(parseWorkoutQuery(new URLSearchParams(`${range}&limit=010&offset=20`))).toEqual({
      endAt: "2026-09-08T00:00:00.000Z",
      limit: 10,
      offset: 20,
      startAt: "2026-09-01T00:00:00.000Z",
    });
  });

  test("rejects coerced numbers, duplicates, and unknown parameters like metric queries", () => {
    for (const suffix of [
      "&limit=0x10",
      "&limit=1e1",
      "&limit=%2010",
      "&limit=10%20",
      "&limit=1.5",
      "&limit=",
      "&offset=1e2",
      "&offset=-1",
      "&limit=5&limit=50",
      "&startAt=2026-09-02T00:00:00.000Z",
      "&foo=1",
    ]) {
      expect(() => parseWorkoutQuery(new URLSearchParams(range + suffix))).toThrow(
        ContractValidationError,
      );
    }
    expect(() => parseWorkoutQuery(new URLSearchParams())).toThrow(ContractValidationError);
  });
});
