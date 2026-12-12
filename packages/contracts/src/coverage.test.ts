import { describe, expect, test } from "bun:test";
import {
  coverageMetricKeys,
  coverageResponseSchema,
  newestCompleteCoverage,
  parseCoverageQuery,
  summarizeCoverage,
} from "./coverage";
import { ContractValidationError, healthMetricKeys, UnknownMetricError } from "./health-api";

const startAt = "2026-09-01T00:00:00.000Z";
const endAt = "2026-09-04T00:00:00.000Z";
const day = 86_400_000;

describe("coverage query", () => {
  test("accepts a bounded range with an optional metric and limit", () => {
    expect(parseCoverageQuery(new URLSearchParams({ startAt, endAt }))).toEqual({
      endAt,
      limit: 1_000,
      startAt,
    });
    expect(
      parseCoverageQuery(new URLSearchParams({ startAt, endAt, limit: "10", metricKey: "steps" })),
    ).toEqual({ endAt, limit: 10, metricKey: "steps", startAt });
    expect(parseCoverageQuery(new URLSearchParams({ startAt, endAt, order: "desc" }))).toEqual({
      endAt,
      limit: 1_000,
      order: "desc",
      startAt,
    });
    expect(
      parseCoverageQuery(
        new URLSearchParams({
          startAt: "2025-09-03T00:00:00.000Z",
          endAt: "2026-09-04T00:00:00.000Z",
        }),
      ).limit,
    ).toBe(1_000);
  });

  test.each([
    ["missing range", ""],
    ["missing endAt", `startAt=${startAt}`],
    ["date-only timestamp", `startAt=2026-09-01&endAt=${endAt}`],
    ["timestamp without milliseconds", `startAt=2026-09-01T00:00:00Z&endAt=${endAt}`],
    ["reversed range", `startAt=${endAt}&endAt=${startAt}`],
    ["empty range", `startAt=${startAt}&endAt=${startAt}`],
    ["range over 366 days", `startAt=2025-09-01T00:00:00.000Z&endAt=${endAt}`],
    ["zero limit", `startAt=${startAt}&endAt=${endAt}&limit=0`],
    ["limit over 1000", `startAt=${startAt}&endAt=${endAt}&limit=1001`],
    ["hex limit", `startAt=${startAt}&endAt=${endAt}&limit=0x10`],
    ["exponent limit", `startAt=${startAt}&endAt=${endAt}&limit=1e1`],
    ["empty limit", `startAt=${startAt}&endAt=${endAt}&limit=`],
    ["uppercase metric", `startAt=${startAt}&endAt=${endAt}&metricKey=Steps`],
    ["empty metric", `startAt=${startAt}&endAt=${endAt}&metricKey=`],
    ["unknown parameter", `startAt=${startAt}&endAt=${endAt}&foo=1`],
    ["unknown order", `startAt=${startAt}&endAt=${endAt}&order=newest`],
    ["duplicate parameter", `startAt=${startAt}&startAt=${startAt}&endAt=${endAt}`],
  ])("rejects %s", (_label, search) => {
    expect(() => parseCoverageQuery(new URLSearchParams(search))).toThrow(ContractValidationError);
  });

  test("a well-formed metric key outside the coverage keys is unknown, not empty", () => {
    expect(() =>
      parseCoverageQuery(new URLSearchParams({ startAt, endAt, metricKey: "made_up" })),
    ).toThrow(UnknownMetricError);
    expect(() =>
      parseCoverageQuery(new URLSearchParams({ startAt, endAt, metricKey: "Steps" })),
    ).not.toThrow(UnknownMetricError);
    for (const metricKey of coverageMetricKeys) {
      expect(parseCoverageQuery(new URLSearchParams({ startAt, endAt, metricKey })).metricKey).toBe(
        metricKey,
      );
    }
  });

  test("coverage keys are the health metric keys plus the workouts marker", () => {
    expect([...coverageMetricKeys]).toEqual([...healthMetricKeys, "workouts"]);
  });
});

describe("coverage response", () => {
  test("accepts every honest coverage state and rejects invented ones", () => {
    const interval = { endAt, metricKey: "steps", sourceScope: "daily:UTC", startAt };
    for (const state of ["not_fetched", "fetched_empty", "fetched_present", "failed"]) {
      expect(
        coverageResponseSchema.parse({ intervals: [{ ...interval, state }], truncated: false })
          .intervals,
      ).toHaveLength(1);
    }
    expect(() =>
      coverageResponseSchema.parse({
        intervals: [{ ...interval, state: "probably_zero" }],
        truncated: false,
      }),
    ).toThrow();
    expect(() =>
      coverageResponseSchema.parse({
        intervals: [{ ...interval, state: "fetched_empty", extra: 1 }],
        truncated: false,
      }),
    ).toThrow();
    expect(coverageResponseSchema.parse({ intervals: [], truncated: true }).truncated).toBe(true);
    expect(() => coverageResponseSchema.parse({ intervals: [] })).toThrow();
    expect(() => coverageResponseSchema.parse({ intervals: [], truncated: "no" })).toThrow();
  });
});

describe("coverage summary", () => {
  const range = { endAt, startAt };
  const interval = (metricKey: string, from: number, to: number, state: string) => ({
    endAt: new Date(Date.parse(startAt) + to * day).toISOString(),
    metricKey,
    sourceScope: "daily:UTC",
    startAt: new Date(Date.parse(startAt) + from * day).toISOString(),
    state: state as "fetched_empty",
  });

  test("separates fetched present, fetched empty, recorded not fetched, and never fetched", () => {
    const summary = summarizeCoverage(
      [
        interval("steps", 0, 1, "fetched_present"),
        interval("steps", 1, 2, "fetched_empty"),
        interval("vo2_max", -10, 10, "not_fetched"),
        interval("heart_rate", 2, 3, "failed"),
      ],
      range,
      ["steps", "sleep_total_minutes"],
    );
    expect(summary).toEqual([
      {
        failed: 0,
        fetchedEmpty: 1,
        fetchedPresent: 1,
        metricKey: "steps",
        notFetched: 0,
        uncoveredMilliseconds: day,
      },
      {
        failed: 0,
        fetchedEmpty: 0,
        fetchedPresent: 0,
        metricKey: "sleep_total_minutes",
        notFetched: 0,
        uncoveredMilliseconds: 3 * day,
      },
      {
        failed: 1,
        fetchedEmpty: 0,
        fetchedPresent: 0,
        metricKey: "heart_rate",
        notFetched: 0,
        uncoveredMilliseconds: 2 * day,
      },
      {
        failed: 0,
        fetchedEmpty: 0,
        fetchedPresent: 0,
        metricKey: "vo2_max",
        notFetched: 1,
        uncoveredMilliseconds: 0,
      },
    ]);
  });

  test("does not double-count overlapping intervals when measuring the uncovered time", () => {
    const [steps] = summarizeCoverage(
      [interval("steps", 0, 2, "fetched_present"), interval("steps", 1, 2.5, "fetched_empty")],
      range,
    );
    expect(steps?.uncoveredMilliseconds).toBe(day / 2);
  });
});

describe("newest complete coverage", () => {
  const range = { endAt, startAt };
  const interval = (metricKey: string, from: number, to: number) => ({
    endAt: new Date(Date.parse(startAt) + to * day).toISOString(),
    metricKey,
    sourceScope: "daily:UTC",
    startAt: new Date(Date.parse(startAt) + from * day).toISOString(),
    state: "fetched_present" as const,
  });

  test("a complete read describes the whole range", () => {
    const intervals = [interval("steps", 2, 3), interval("steps", 0, 1)];
    expect(newestCompleteCoverage({ intervals, truncated: false }, range)).toEqual({
      intervals,
      range,
      truncated: false,
    });
  });

  test("a truncated newest-first read describes only the time after its oldest end", () => {
    // Newest-first: the read stopped somewhere among the intervals ending on day 1, so day 0
    // to day 1 may be missing rows and must not be reported as never fetched.
    const result = newestCompleteCoverage(
      {
        intervals: [interval("steps", 2, 3), interval("steps", 1, 2), interval("heart_rate", 0, 1)],
        truncated: true,
      },
      range,
    );
    expect(result.range).toEqual({ endAt, startAt: interval("steps", 0, 1).endAt });
    expect(result.intervals.map((item) => item.metricKey)).toEqual(["steps", "steps"]);
    expect(result.truncated).toBe(true);
    expect(summarizeCoverage(result.intervals, result.range, ["steps"])[0]).toMatchObject({
      fetchedPresent: 2,
      uncoveredMilliseconds: 0,
    });
  });

  test("a long interval reaching into the described window still counts", () => {
    const result = newestCompleteCoverage(
      { intervals: [interval("steps", -5, 3), interval("steps", 0, 2)], truncated: true },
      range,
    );
    expect(result.range.startAt).toBe(interval("steps", 0, 2).endAt);
    expect(result.intervals).toHaveLength(1);
    expect(summarizeCoverage(result.intervals, result.range)[0]?.uncoveredMilliseconds).toBe(0);
  });
});
