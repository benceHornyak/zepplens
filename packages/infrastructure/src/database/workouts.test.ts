import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { applyMigrations } from "./migrations";
import { SqliteHealthQuery } from "./sqlite-health-query";
import { SqliteSyncRepository } from "./sqlite-sync-repository";

test("workouts persist atomically, deduplicate, and use bounded read queries", async () => {
  using db = new Database(":memory:");
  applyMigrations(db);
  const repo = new SqliteSyncRepository(db);
  await repo.beginRun("run", "2026-09-04T00:00:00.000Z");
  const workout = {
    id: "a".repeat(64),
    startedAt: "2026-09-03T12:00:00.000Z",
    endedAt: "2026-09-03T12:10:00.000Z",
    sport: "1",
    durationSeconds: 600,
    distanceMeters: 1000,
    caloriesKcal: 50,
    averageHeartRate: 120,
    maximumHeartRate: null,
    ascentMeters: null,
    descentMeters: null,
    detailState: "fetched" as const,
    detailHeartRate: null,
    rawRecordIndex: 0,
  };
  const batch = {
    cursor: {
      endpoint: "/workouts",
      sourceScope: "extended:workouts",
      value: "2026-09-04T00:00:00.000Z",
    },
    coverage: [
      {
        metricKey: "workouts",
        startAt: "2026-09-01T00:00:00.000Z",
        endAt: "2026-09-04T00:00:00.000Z",
        state: "fetched_present" as const,
      },
    ],
    metrics: [],
    rawRecords: [
      {
        endpoint: "/workouts",
        sourceScope: "extended:workouts",
        fetchedAt: "2026-09-04T00:00:00.000Z",
        payloadJson: "{}",
      },
    ],
    workouts: [workout],
  };
  await repo.commitBatch("run", batch);
  await repo.commitBatch("run", batch);
  const query = new SqliteHealthQuery(db);
  expect(
    query.workouts({
      startAt: "2026-09-01T00:00:00.000Z",
      endAt: "2026-09-04T00:00:00.000Z",
      limit: 10,
    }),
  ).toMatchObject({
    fetchedUntil: "2026-09-04T00:00:00.000Z",
    items: [{ id: workout.id }],
    nextOffset: null,
    state: "fetched_present",
  });
  expect(query.workout(workout.id)).toMatchObject({ durationSeconds: 600 });
  expect(query.workout("b".repeat(64))).toBeNull();
  expect(() =>
    query.workouts({
      startAt: "2026-09-01T00:00:00.000Z",
      endAt: "2026-09-04T00:00:00.000Z",
      limit: 10000,
    }),
  ).toThrow();
  await expect(
    repo.commitBatch("run", {
      ...batch,
      workouts: [{ ...workout, id: "b".repeat(64), rawRecordIndex: 9 }],
    }),
  ).rejects.toThrow();
  expect(query.workout("b".repeat(64))).toBeNull();
});

function workoutArchive() {
  const db = new Database(":memory:");
  applyMigrations(db);
  const repo = new SqliteSyncRepository(db);
  const sync = async (
    startAt: string,
    endAt: string,
    state: "fetched_empty" | "fetched_present" | "not_fetched" | "failed",
    startedAt: string[] = [],
  ) => {
    const runId = `run-${endAt}`;
    await repo.beginRun(runId, endAt);
    await repo.commitBatch(runId, {
      cursor: { endpoint: "/workouts", sourceScope: "extended:workouts", value: endAt },
      coverage: [{ metricKey: "workouts", startAt, endAt, state }],
      metrics: [],
      rawRecords: [
        {
          endpoint: "/workouts",
          sourceScope: "extended:workouts",
          fetchedAt: endAt,
          payloadJson: JSON.stringify({ endAt }),
        },
      ],
      workouts: startedAt.map((s, i) => ({
        id: (i.toString(16) + s.replace(/\D/g, "")).padEnd(64, "0").slice(0, 64),
        startedAt: s,
        endedAt: new Date(Date.parse(s) + 600000).toISOString(),
        sport: "1",
        durationSeconds: 600,
        distanceMeters: null,
        caloriesKcal: null,
        averageHeartRate: null,
        maximumHeartRate: null,
        ascentMeters: null,
        descentMeters: null,
        detailState: "fetched" as const,
        detailHeartRate: null,
        rawRecordIndex: 0,
      })),
    });
    await repo.finishRun(runId, "succeeded", endAt);
  };
  const page = (startAt: string, endAt: string) => {
    const { fetchedUntil, state } = new SqliteHealthQuery(db).workouts({
      startAt,
      endAt,
      limit: 20,
    });
    return { fetchedUntil, state };
  };
  return { db, page, sync };
}

test("a range running past the last sync is not claimed empty after the sync", async () => {
  const archive = workoutArchive();
  await archive.sync("2026-09-01T00:00:00.000Z", "2026-09-04T00:00:00.000Z", "fetched_empty");
  // Sep 4 to Oct 19 was never synced, so only the covered prefix may read empty.
  expect(archive.page("2026-09-01T00:00:00.000Z", "2026-10-19T00:00:00.000Z")).toEqual({
    fetchedUntil: "2026-09-04T00:00:00.000Z",
    state: "partially_fetched",
  });
  expect(archive.page("2026-09-02T00:00:00.000Z", "2026-09-03T00:00:00.000Z")).toEqual({
    fetchedUntil: "2026-09-03T00:00:00.000Z",
    state: "fetched_empty",
  });
  archive.db.close();
});

test("a zero-workout sync reads empty through the sync instant, not beyond it", async () => {
  const archive = workoutArchive();
  await archive.sync("2026-08-05T00:00:00.000Z", "2026-09-04T12:00:00.000Z", "fetched_empty");
  // The dashboard window ends at page-load time, one second after the sync instant.
  expect(archive.page("2026-08-05T12:00:00.000Z", "2026-09-04T12:00:01.000Z")).toEqual({
    fetchedUntil: "2026-09-04T12:00:00.000Z",
    state: "partially_fetched",
  });
  expect(archive.page("2026-08-10T00:00:00.000Z", "2026-09-04T12:00:00.000Z")).toEqual({
    fetchedUntil: "2026-09-04T12:00:00.000Z",
    state: "fetched_empty",
  });
  // Nothing at or after the most recent sync instant has been fetched.
  expect(archive.page("2026-09-04T12:00:00.000Z", "2026-09-05T00:00:00.000Z")).toEqual({
    fetchedUntil: null,
    state: "not_fetched",
  });
  // A range starting before the first fetched instant starts in a real hole.
  expect(archive.page("2026-08-01T00:00:00.000Z", "2026-09-04T00:00:00.000Z")).toEqual({
    fetchedUntil: null,
    state: "not_fetched",
  });
  archive.db.close();
});

test("adjacent and overlapping sync intervals cover a range together; real holes do not", async () => {
  const archive = workoutArchive();
  await archive.sync("2026-08-01T00:00:00.000Z", "2026-08-10T00:00:00.000Z", "fetched_empty");
  await archive.sync("2026-08-10T00:00:00.000Z", "2026-08-20T00:00:00.000Z", "fetched_empty");
  await archive.sync("2026-08-15T00:00:00.000Z", "2026-08-25T00:00:00.000Z", "fetched_empty");
  expect(archive.page("2026-08-05T00:00:00.000Z", "2026-08-22T00:00:00.000Z")).toEqual({
    fetchedUntil: "2026-08-22T00:00:00.000Z",
    state: "fetched_empty",
  });
  await archive.sync("2026-09-01T00:00:00.000Z", "2026-09-04T00:00:00.000Z", "fetched_empty");
  // 2026-08-25..2026-09-01 was never fetched: coverage stops at the hole, even though later
  // time is covered again.
  expect(archive.page("2026-08-20T00:00:00.000Z", "2026-09-03T00:00:00.000Z")).toEqual({
    fetchedUntil: "2026-08-25T00:00:00.000Z",
    state: "partially_fetched",
  });
  expect(archive.page("2026-08-26T00:00:00.000Z", "2026-09-03T00:00:00.000Z")).toEqual({
    fetchedUntil: null,
    state: "not_fetched",
  });
  expect(archive.page("2026-09-02T00:00:00.000Z", "2026-09-10T00:00:00.000Z")).toEqual({
    fetchedUntil: "2026-09-04T00:00:00.000Z",
    state: "partially_fetched",
  });
  archive.db.close();
});

test("an unsupported workouts fetch never counts as coverage", async () => {
  const archive = workoutArchive();
  await archive.sync("2026-08-01T00:00:00.000Z", "2026-08-10T00:00:00.000Z", "fetched_empty");
  await archive.sync("2026-08-03T00:00:00.000Z", "2026-08-20T00:00:00.000Z", "not_fetched");
  expect(archive.page("2026-08-02T00:00:00.000Z", "2026-08-09T00:00:00.000Z")).toEqual({
    fetchedUntil: "2026-08-09T00:00:00.000Z",
    state: "fetched_empty",
  });
  // A later unsupported interval does not extend coverage past the last real fetch.
  expect(archive.page("2026-08-05T00:00:00.000Z", "2026-08-15T00:00:00.000Z")).toEqual({
    fetchedUntil: "2026-08-10T00:00:00.000Z",
    state: "partially_fetched",
  });
  expect(archive.page("2026-08-12T00:00:00.000Z", "2026-08-15T00:00:00.000Z")).toEqual({
    fetchedUntil: null,
    state: "not_fetched",
  });
  archive.db.close();
});

test("workout pages list newest first with stable offset paging", async () => {
  const archive = workoutArchive();
  const starts = [
    "2026-08-02T07:30:00.000Z",
    "2026-08-03T07:30:00.000Z",
    "2026-08-03T07:30:00.000Z",
    "2026-08-04T07:30:00.000Z",
    "2026-08-05T07:30:00.000Z",
  ];
  await archive.sync(
    "2026-08-01T00:00:00.000Z",
    "2026-08-06T00:00:00.000Z",
    "fetched_present",
    starts,
  );
  const query = new SqliteHealthQuery(archive.db);
  const page = (offset: number) =>
    query.workouts({
      startAt: "2026-08-01T00:00:00.000Z",
      endAt: "2026-08-07T00:00:00.000Z",
      limit: 2,
      offset,
    });
  const pages = [page(0), page(2), page(4)];
  expect(pages.map((p) => p.nextOffset)).toEqual([2, 4, null]);
  expect(pages.map((p) => p.state)).toEqual([
    "fetched_present",
    "fetched_present",
    "fetched_present",
  ]);
  // The range runs a day past the sync, so the listing is only known complete up to it.
  expect(pages.map((p) => p.fetchedUntil)).toEqual(Array(3).fill("2026-08-06T00:00:00.000Z"));
  const listed = pages.flatMap((p) => p.items);
  expect(listed.map((w) => w.startedAt)).toEqual([...starts].reverse());
  expect(new Set(listed.map((w) => w.id)).size).toBe(5);
  expect(page(0).items.map((w) => w.id)).toEqual(pages[0]?.items.map((w) => w.id) ?? []);
  const tied = listed.filter((w) => w.startedAt === "2026-08-03T07:30:00.000Z").map((w) => w.id);
  expect(tied).toEqual([...tied].sort().reverse());
  archive.db.close();
});

test("archive bounds include empty and failed intervals without claiming coverage between them", async () => {
  const archive = workoutArchive();
  using db = archive.db;
  const query = new SqliteHealthQuery(db);
  expect(query.workoutBounds()).toBeUndefined();
  const startAt = "2010-01-01T00:00:00.000Z";
  const endAt = "2026-01-01T00:00:00.000Z";
  await archive.sync(startAt, "2010-01-02T00:00:00.000Z", "fetched_empty");
  await archive.sync("2025-12-31T00:00:00.000Z", endAt, "failed");
  expect(query.workoutBounds()).toEqual({ startAt, endAt });
  expect(archive.page(startAt, "2010-01-04T00:00:00.000Z").fetchedUntil).toBe(
    "2010-01-02T00:00:00.000Z",
  );
});
