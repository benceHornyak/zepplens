import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { metricQueryOptions, statusQueryOptions } from "./queries";

describe("metric series reads", () => {
  test("ask for the newest samples and hand them back oldest-first", async () => {
    const requested: string[] = [];
    const sample = (minute: number) => ({
      metricKey: "heart_rate",
      observedAt: new Date(Date.UTC(2026, 8, 7, 16, minute)).toISOString(),
      unit: "bpm",
      value: { state: "observed", value: 60 + minute },
    });
    const fetcher = async (input: RequestInfo | URL) => {
      requested.push(String(input));
      return Response.json([sample(38), sample(37), sample(36)]);
    };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const data = await client.fetchQuery(
      metricQueryOptions(
        "heart_rate",
        { endAt: "2026-09-07T16:39:00.000Z", startAt: "2026-08-31T16:39:00.000Z" },
        fetcher,
      ),
    );

    const search = new URL(requested[0] ?? "", "http://127.0.0.1").searchParams;
    expect(search.get("order")).toBe("desc");
    expect(search.get("limit")).toBe("10000");
    expect(data.truncated).toBe(false);
    expect(data.observations.map((item) => item.observedAt)).toEqual([
      sample(36).observedAt,
      sample(37).observedAt,
      sample(38).observedAt,
    ]);
  });
});

describe("TanStack Query integration", () => {
  test("caches status reads and refetches after invalidation", async () => {
    let requests = 0;
    const fetcher = async () => {
      requests += 1;
      return Response.json({
        counts: { coverage: 1, metrics: 2, rawRecords: 3 },
        lastSync: null,
      });
    };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const options = statusQueryOptions(fetcher);

    await client.fetchQuery(options);
    await client.fetchQuery(options);
    expect(requests).toBe(1);
    await client.invalidateQueries({ queryKey: ["status"] });
    await client.fetchQuery(options);
    expect(requests).toBe(2);
  });

  test("rejects an invalid response instead of caching a drifting shape", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await expect(
      client.fetchQuery(statusQueryOptions(async () => Response.json({ counts: { metrics: -1 } }))),
    ).rejects.toThrow("Status response is invalid");
  });
});
