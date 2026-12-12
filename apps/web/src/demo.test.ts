import { expect, test } from "bun:test";
import { fetchCoverage, fetchMetricSeries, fetchStatus, fetchWorkouts } from "./api";
import { createDemoFetch } from "./demo";

test("synthetic archive supports real API contracts, pagination and gaps", async () => {
  const endAt = "2026-07-01T00:00:00.000Z";
  const read = createDemoFetch(Date.parse(endAt));
  const range = { startAt: "2026-01-01T00:00:00.000Z", endAt, limit: 10 };
  expect((await fetchStatus(read)).lastSync?.status).toBe("succeeded");
  const one = await fetchWorkouts(range, read);
  expect(one.nextOffset).toBe(10);
  const two = await fetchWorkouts({ ...range, offset: 10 }, read);
  expect(one.items[0]?.id).not.toEqual(two.items[0]?.id);
  expect((await fetchCoverage(range, read)).intervals.length).toBeGreaterThan(0);
  expect((await fetchMetricSeries({ ...range, metricKey: "steps" }, read)).truncated).toBe(true);
  expect(
    (
      await fetchWorkouts(
        { ...range, startAt: "2001-01-01T00:00:00.000Z", endAt: "2001-02-01T00:00:00.000Z" },
        read,
      )
    ).state,
  ).toBe("not_fetched");
});
