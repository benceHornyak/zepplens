import { describe, expect, test } from "bun:test";
import {
  type SyncBatch,
  type SyncDataSource,
  SyncHealthData,
  type SyncRepository,
} from "./sync-health-data";

const batch: SyncBatch = {
  coverage: [
    {
      endAt: "2026-09-02T00:00:00.000Z",
      metricKey: "steps",
      startAt: "2026-09-01T00:00:00.000Z",
      state: "fetched_present",
    },
  ],
  cursor: { endpoint: "/steps", sourceScope: "daily", value: "next-2" },
  metrics: [
    {
      metricKey: "steps",
      observedAt: "2026-09-01T00:00:00.000Z",
      unit: "count",
      value: { state: "observed", value: 0 },
    },
  ],
  rawRecords: [
    {
      endpoint: "/steps",
      fetchedAt: "2026-09-02T00:01:00.000Z",
      payloadJson: '{"steps":0}',
      sourceScope: "daily",
    },
  ],
};

describe("SyncHealthData", () => {
  test("uses stored cursors and commits each fetched batch before succeeding", async () => {
    const events: string[] = [];
    const repository: SyncRepository = {
      beginRun: async () => events.push("begin"),
      commitBatch: async (_runId, received) => events.push(`commit:${received.cursor.value}`),
      finishRun: async (_runId, status) => events.push(`finish:${status}`),
      loadCursors: async () => {
        events.push("cursors");
        return [{ endpoint: "/steps", sourceScope: "daily", value: "next-1" }];
      },
    };
    const source: SyncDataSource = {
      async *fetch({ cursors }) {
        events.push(`fetch:${cursors[0]?.value}`);
        yield batch;
      },
    };

    const result = await new SyncHealthData(source, repository, {
      createRunId: () => "run-1",
      now: () => new Date("2026-09-02T00:00:00.000Z"),
    }).execute(undefined, (count) => events.push(`saved:${count}`));

    expect(result).toEqual({ batchesCommitted: 1, runId: "run-1", status: "succeeded" });
    expect(events).toEqual([
      "begin",
      "cursors",
      "fetch:next-1",
      "commit:next-2",
      "saved:1",
      "finish:succeeded",
    ]);
  });

  test("records failure or cancellation without committing an unfetched cursor", async () => {
    const statuses: string[] = [];
    const repository: SyncRepository = {
      beginRun: async () => undefined,
      commitBatch: async () => undefined,
      finishRun: async (_runId, status) => statuses.push(status),
      loadCursors: async () => [],
    };
    const failedSource: SyncDataSource = {
      async *fetch() {
        yield batch;
        throw new Error("source unavailable");
      },
    };
    await expect(new SyncHealthData(failedSource, repository).execute()).rejects.toThrow(
      "source unavailable",
    );
    expect(statuses).toEqual(["failed"]);

    const controller = new AbortController();
    controller.abort();
    const cancelledSource: SyncDataSource = {
      async *fetch() {
        yield batch;
      },
    };
    await expect(
      new SyncHealthData(cancelledSource, repository).execute(controller.signal),
    ).rejects.toThrow("cancelled");
    expect(statuses).toEqual(["failed", "cancelled"]);
  });
});
