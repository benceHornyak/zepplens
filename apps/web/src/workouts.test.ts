import { expect, test } from "bun:test";
import { fetchWorkouts } from "./api";

test("workout client validates response and transmits range and pagination", async () => {
  const input = {
    startAt: "2026-09-01T00:00:00.000Z",
    endAt: "2026-09-04T00:00:00.000Z",
    limit: 20,
    offset: 20,
  };
  const result = await fetchWorkouts(input, async (url) => {
    expect(String(url)).toContain("offset=20");
    return Response.json({
      fetchedUntil: "2026-09-04T00:00:00.000Z",
      items: [],
      nextOffset: null,
      state: "fetched_empty",
    });
  });
  expect(result.state).toBe("fetched_empty");
  await expect(
    fetchWorkouts(input, async () => Response.json({ items: [{ location: "secret" }] })),
  ).rejects.toThrow();
});

test("workout client rejects pages whose state contradicts their coverage", async () => {
  const input = {
    startAt: "2026-09-01T00:00:00.000Z",
    endAt: "2026-10-19T00:00:00.000Z",
    limit: 20,
  };
  const page = (body: object) => fetchWorkouts(input, async () => Response.json(body));
  // Without fetchedUntil a client cannot tell how much of the range an empty page speaks for.
  await expect(page({ items: [], nextOffset: null, state: "fetched_empty" })).rejects.toThrow();
  await expect(
    page({ fetchedUntil: null, items: [], nextOffset: null, state: "fetched_empty" }),
  ).rejects.toThrow();
  await expect(
    page({ fetchedUntil: null, items: [], nextOffset: null, state: "partially_fetched" }),
  ).rejects.toThrow();
  await expect(
    page({
      fetchedUntil: "2026-09-04T00:00:00.000Z",
      items: [],
      nextOffset: null,
      state: "partially_fetched",
    }),
  ).resolves.toMatchObject({ state: "partially_fetched" });
});
