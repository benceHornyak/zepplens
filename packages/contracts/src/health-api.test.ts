import { describe, expect, test } from "bun:test";
import {
  archiveHealthStatusSchema,
  ContractValidationError,
  healthStatusSchema,
  metricObservationSchema,
  metricSeriesQuerySchema,
  missingReasons,
  parseHealthStatus,
  parseMetricObservations,
  parseMetricSeriesQuery,
  UnknownMetricError,
  validateMetricSeriesQuery,
} from "./health-api";
import { calendarDateSchema, canonicalTimestampSchema, metricKeySchema } from "./primitives";

const range = "startAt=2026-09-01T00:00:00.000Z&endAt=2026-09-08T00:00:00.000Z";

describe("metric series query parsing", () => {
  test("rejects well-formed keys outside the known metric set as unknown, not empty", () => {
    expect(parseMetricSeriesQuery("heart_rate", new URLSearchParams(range)).metricKey).toBe(
      "heart_rate",
    );
    for (const key of ["not_a_metric", "heart_rate_bpm", "step"]) {
      expect(() => parseMetricSeriesQuery(key, new URLSearchParams(range))).toThrow(
        UnknownMetricError,
      );
    }
    expect(() => parseMetricSeriesQuery("Steps", new URLSearchParams(range))).not.toThrow(
      UnknownMetricError,
    );
    expect(() => parseMetricSeriesQuery("Steps", new URLSearchParams(range))).toThrow(
      ContractValidationError,
    );
  });

  test("caps the range at 366 days like MCP and workouts", () => {
    const start = "2025-01-01T00:00:00.000Z";
    expect(() =>
      parseMetricSeriesQuery(
        "steps",
        new URLSearchParams(`startAt=${start}&endAt=2026-01-02T00:00:00.000Z`),
      ),
    ).not.toThrow();
    expect(() =>
      parseMetricSeriesQuery(
        "steps",
        new URLSearchParams(`startAt=${start}&endAt=2026-01-02T00:00:00.001Z`),
      ),
    ).toThrow(ContractValidationError);
  });

  test("accepts an explicit newest-first order and rejects anything else", () => {
    expect(parseMetricSeriesQuery("steps", new URLSearchParams(range)).order).toBe("asc");
    expect(parseMetricSeriesQuery("steps", new URLSearchParams(`${range}&order=desc`)).order).toBe(
      "desc",
    );
    for (const suffix of ["&order=DESC", "&order=", "&order=asc&order=desc"]) {
      expect(() => parseMetricSeriesQuery("steps", new URLSearchParams(range + suffix))).toThrow(
        ContractValidationError,
      );
    }
  });

  test("rejects duplicate, unknown, and non-decimal parameters", () => {
    for (const suffix of [
      "&startAt=2026-09-02T00:00:00.000Z",
      "&foo=1",
      "&limit=0x10",
      "&limit=1e1",
      "&limit=%2010",
      "&limit=",
      "&limit=5&limit=6",
    ]) {
      expect(() => parseMetricSeriesQuery("steps", new URLSearchParams(range + suffix))).toThrow(
        ContractValidationError,
      );
    }
    expect(parseMetricSeriesQuery("steps", new URLSearchParams(`${range}&limit=010`)).limit).toBe(
      10,
    );
  });
});

describe("health API response schemas", () => {
  test("accepts honest zero and missing values", () => {
    expect(
      parseMetricObservations([
        {
          metricKey: "steps",
          observedAt: "2026-09-01T00:00:00.000Z",
          unit: "count",
          value: { state: "observed", value: 0 },
        },
        {
          metricKey: "steps",
          observedAt: "2026-09-02T00:00:00.000Z",
          unit: "count",
          value: { reason: "not_provided", state: "missing" },
        },
      ]),
    ).toHaveLength(2);
    expect(
      parseHealthStatus({ counts: { coverage: 0, metrics: 2, rawRecords: 1 }, lastSync: null }),
    ).toEqual({ counts: { coverage: 0, metrics: 2, rawRecords: 1 }, lastSync: null });
  });

  test("rejects invented missing reasons, invalid timestamps, and negative counts", () => {
    expect(() =>
      parseMetricObservations([
        {
          metricKey: "steps",
          observedAt: "yesterday",
          unit: "count",
          value: { reason: "probably_zero", state: "missing" },
        },
      ]),
    ).toThrow(ContractValidationError);
    expect(() =>
      parseHealthStatus({ counts: { coverage: -1, metrics: 0, rawRecords: 0 }, lastSync: null }),
    ).toThrow(ContractValidationError);
  });

  test("enforces strict status shapes for archive and dashboard contracts", () => {
    const base = {
      counts: { coverage: 1, metrics: 2, rawRecords: 3 },
      lastSync: {
        completedAt: "2026-09-01T00:05:00.000Z",
        startedAt: "2026-09-01T00:00:00.000Z",
        status: "succeeded",
      },
    };
    expect(archiveHealthStatusSchema.parse(base)).toEqual(base);
    expect(
      archiveHealthStatusSchema.safeParse({ ...base, network: { exposure: "lan" } }).success,
    ).toBe(false);
    expect(healthStatusSchema.parse(base)).toEqual(base);
    expect(healthStatusSchema.parse({ ...base, network: { exposure: "loopback" } })).toEqual({
      ...base,
      network: { exposure: "loopback" },
    });
    for (const invalid of [
      { counts: { metrics: -1 } },
      { ...base, extra: true },
      { ...base, network: undefined },
      { ...base, network: null },
      { ...base, network: { exposure: "lan", host: "0.0.0.0" } },
      { ...base, counts: { ...base.counts, extra: 1 } },
      { ...base, lastSync: { ...base.lastSync, startedAt: "2026-09-01T00:00:00Z" } },
    ]) {
      expect(() => parseHealthStatus(invalid)).toThrow(
        new ContractValidationError("Status response is invalid"),
      );
    }
  });

  test("enforces observation bounds, finite numbers, exact keys, and non-empty units", () => {
    const valid = {
      metricKey: "steps",
      observedAt: "2026-09-01T00:00:00.000Z",
      unit: "count",
      value: { state: "observed" as const, value: "active" },
    };
    expect(metricObservationSchema.parse(valid)).toEqual(valid);
    for (const reason of missingReasons) {
      expect(
        metricObservationSchema.parse({
          ...valid,
          value: { reason, state: "missing" },
        }).value,
      ).toEqual({ reason, state: "missing" });
    }
    for (const invalid of [
      { ...valid, extra: 1 },
      { ...valid, metricKey: "Steps" },
      { ...valid, observedAt: "2026-09-01T00:00:00Z" },
      { ...valid, unit: "" },
      { ...valid, value: { state: "observed", value: Number.NaN } },
      { ...valid, value: { state: "observed", value: Number.POSITIVE_INFINITY } },
      { ...valid, value: { state: "observed", value: 1, extra: 2 } },
      { ...valid, value: { reason: "source_gap", state: "missing", extra: 2 } },
    ]) {
      expect(() => parseMetricObservations([invalid])).toThrow(ContractValidationError);
    }
    const maxBatch = Array.from({ length: 10_001 }, () => valid);
    expect(() => parseMetricObservations(maxBatch)).toThrow(ContractValidationError);
  });

  test("validates metric series query objects strictly", () => {
    const valid = {
      endAt: "2026-09-08T00:00:00.000Z",
      limit: 500,
      metricKey: "steps",
      startAt: "2026-09-01T00:00:00.000Z",
    };
    expect(validateMetricSeriesQuery(valid)).toEqual(valid);
    expect(metricSeriesQuerySchema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
    expect(() =>
      validateMetricSeriesQuery({ ...valid, endAt: "2027-09-08T00:00:00.000Z" }),
    ).toThrow("at most 366 days");
    expect(() => validateMetricSeriesQuery({ ...valid, limit: 0 })).toThrow(
      ContractValidationError,
    );
  });
});

describe("shared contract primitives", () => {
  test("canonicalTimestampSchema accepts only canonical ISO 8601 UTC timestamps", () => {
    expect(canonicalTimestampSchema.parse("2026-09-01T00:00:00.000Z")).toBe(
      "2026-09-01T00:00:00.000Z",
    );
    for (const invalid of [
      "",
      "2026-09-01",
      "2026-09-01T00:00:00Z",
      "2026-09-01T02:00:00.000+02:00",
      "2026-02-30T00:00:00.000Z",
      "not-a-timestamp",
    ]) {
      expect(canonicalTimestampSchema.safeParse(invalid).success).toBe(false);
    }
  });

  test("calendarDateSchema accepts only real YYYY-MM-DD calendar dates", () => {
    expect(calendarDateSchema.parse("2024-02-29")).toBe("2024-02-29");
    expect(calendarDateSchema.parse("2026-09-01")).toBe("2026-09-01");
    for (const invalid of [
      "",
      "2026-9-01",
      "2026-02-29",
      "2026-04-31",
      "2026-13-01",
      "2026-09-01T00:00:00.000Z",
    ]) {
      expect(calendarDateSchema.safeParse(invalid).success).toBe(false);
    }
  });

  test("metricKeySchema matches lowercase snake_case keys up to 64 characters", () => {
    expect(metricKeySchema.parse("steps")).toBe("steps");
    expect(metricKeySchema.parse("a".repeat(64))).toBe("a".repeat(64));
    for (const invalid of ["", "Steps", "1steps", "_steps", "heart-rate", "a".repeat(65)]) {
      expect(metricKeySchema.safeParse(invalid).success).toBe(false);
    }
  });
});
