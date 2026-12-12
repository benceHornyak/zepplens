import { describe, expect, test } from "bun:test";
import type {
  CoverageQuery,
  HealthCoverageReadModel,
  HealthReadModel,
} from "@zepplens/application";
import { startDashboardServer } from "./dashboard-server";

const startAt = "2026-09-01T00:00:00.000Z";
const endAt = "2026-09-04T00:00:00.000Z";
// The route forwards the contract's `order` to the shared coverage query.
const coverageCalls: CoverageQuery[] = [];
let storedIntervals = 1;
const query: HealthReadModel & HealthCoverageReadModel = {
  coverage: (input) => {
    coverageCalls.push(input);
    return Array.from({ length: Math.min(storedIntervals, input.limit) }, () => ({
      endAt,
      metricKey: "steps",
      sourceScope: "daily:UTC",
      startAt,
      state: "fetched_empty" as const,
    }));
  },
  metricSeries: () => [],
  status: () => ({ counts: { coverage: 1, metrics: 0, rawRecords: 0 }, lastSync: null }),
  workout: () => null,
  workouts: () => ({ fetchedUntil: null, items: [], nextOffset: null, state: "not_fetched" }),
};

describe("GET /api/v1/coverage", () => {
  test("returns coverage intervals from the shared coverage query with API headers", async () => {
    const server = start();
    try {
      coverageCalls.length = 0;
      const response = await fetch(
        `${server.url}api/v1/coverage?startAt=${startAt}&endAt=${endAt}&metricKey=steps&limit=5`,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("x-zepplens-api-version")).toBe("1");
      expect(await response.json()).toEqual({
        intervals: [
          { endAt, metricKey: "steps", sourceScope: "daily:UTC", startAt, state: "fetched_empty" },
        ],
        truncated: false,
      });
      // One row past the limit tells "the whole range" from "the first `limit` rows".
      expect(coverageCalls).toEqual([{ endAt, limit: 6, metricKey: "steps", startAt }]);

      const unfiltered = await fetch(
        `${server.url}api/v1/coverage?startAt=${startAt}&endAt=${endAt}&order=desc`,
      );
      expect(unfiltered.status).toBe(200);
      expect(coverageCalls[1]).toEqual({ endAt, limit: 1_001, order: "desc", startAt });

      const head = await fetch(`${server.url}api/v1/coverage?startAt=${startAt}&endAt=${endAt}`, {
        method: "HEAD",
      });
      expect(head.status).toBe(200);
      expect(await head.text()).toBe("");
    } finally {
      server.stop();
    }
  });

  test("reports truncation only when the range holds more intervals than the limit", async () => {
    const server = start();
    try {
      const read = async (limit: number) =>
        (await (
          await fetch(
            `${server.url}api/v1/coverage?startAt=${startAt}&endAt=${endAt}&limit=${limit}`,
          )
        ).json()) as { intervals: unknown[]; truncated: boolean };
      storedIntervals = 3;
      expect(await read(3)).toMatchObject({ truncated: false });
      expect((await read(3)).intervals).toHaveLength(3);
      const cut = await read(2);
      expect(cut.truncated).toBe(true);
      expect(cut.intervals).toHaveLength(2);
    } finally {
      storedIntervals = 1;
      server.stop();
    }
  });

  test("an unknown metric key is 404 unknown_metric, like the metrics route", async () => {
    const server = start();
    try {
      coverageCalls.length = 0;
      const response = await fetch(
        `${server.url}api/v1/coverage?startAt=${startAt}&endAt=${endAt}&metricKey=made_up`,
      );
      expect(response.status).toBe(404);
      expect(response.headers.get("x-zepplens-api-version")).toBe("1");
      expect(await response.json()).toEqual({ error: "unknown_metric" });
      expect(coverageCalls).toEqual([]);
      const workouts = await fetch(
        `${server.url}api/v1/coverage?startAt=${startAt}&endAt=${endAt}&metricKey=workouts`,
      );
      expect(workouts.status).toBe(200);
    } finally {
      server.stop();
    }
  });

  test("rejects malformed, unbounded, and unknown parameters without querying", async () => {
    const server = start();
    try {
      coverageCalls.length = 0;
      for (const search of [
        "",
        `startAt=${startAt}`,
        `startAt=2026-09-01&endAt=${endAt}`,
        `startAt=${endAt}&endAt=${startAt}`,
        `startAt=2025-01-01T00:00:00.000Z&endAt=${endAt}`,
        `startAt=${startAt}&endAt=${endAt}&limit=1001`,
        `startAt=${startAt}&endAt=${endAt}&limit=1e1`,
        `startAt=${startAt}&endAt=${endAt}&metricKey=Steps`,
        `startAt=${startAt}&endAt=${endAt}&foo=1`,
        `startAt=${startAt}&endAt=${endAt}&order=newest`,
        `startAt=${startAt}&endAt=${endAt}&limit=5&limit=6`,
      ]) {
        const response = await fetch(`${server.url}api/v1/coverage?${search}`);
        expect(response.status).toBe(400);
        expect(response.headers.get("x-zepplens-api-version")).toBe("1");
        expect(await response.json()).toEqual({ error: "invalid_coverage_query" });
      }
      expect(coverageCalls).toEqual([]);
      expect((await fetch(`${server.url}api/v1/coverage/`)).status).toBe(404);
      expect(
        (
          await fetch(`${server.url}api/v1/coverage?startAt=${startAt}&endAt=${endAt}`, {
            method: "POST",
          })
        ).status,
      ).toBe(405);
    } finally {
      server.stop();
    }
  });
});

describe("status network exposure", () => {
  test("reports loopback by default", async () => {
    const server = start();
    try {
      const status = (await (await fetch(`${server.url}api/v1/status`)).json()) as {
        network: unknown;
      };
      expect(status.network).toEqual({ exposure: "loopback" });
    } finally {
      server.stop();
    }
  });

  test("reports LAN exposure when bound to every interface", async () => {
    const server = start({ allowedHosts: ["127.0.0.1"], hostname: "0.0.0.0" });
    try {
      const status = (await (await fetch(`${server.url}api/v1/status`)).json()) as {
        network: unknown;
      };
      expect(status.network).toEqual({ exposure: "lan" });
    } finally {
      server.stop();
    }
  });
});

function start(
  options: { allowedHosts?: readonly string[]; hostname?: "0.0.0.0" | "127.0.0.1" } = {},
) {
  let lastError: unknown;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      return startDashboardServer({
        ...options,
        html: "<!doctype html><main>dashboard</main>",
        port: 49_152 + ((crypto.getRandomValues(new Uint16Array(1))[0] ?? 0) % 16_383),
        query,
      });
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}
