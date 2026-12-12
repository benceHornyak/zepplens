import { describe, expect, test } from "bun:test";
import { syncProgressSchema } from "@zepplens/contracts";
import { createSyncJob, GuidedSyncError, historyStart } from "./sync-job";

describe("guided imports", () => {
  test("exposes only the failure category and clears it on retry", async () => {
    let count = 0;
    const job = createSyncJob(async () => {
      if (!count++) throw new GuidedSyncError("locked");
    }, new AbortController().signal);
    job.start();
    await job.drain();
    expect(job.snapshot().reason).toBe("locked");
    job.start();
    await job.drain();
    expect(job.snapshot().reason).toBeUndefined();
  });
  test("normal refresh is incremental and history presets count inclusive calendar days", () => {
    const now = new Date("2026-07-14T12:00:00Z");
    expect(historyStart(null, now)).toBeUndefined();
    expect(historyStart("month", now)).toBe("2026-06-15");
    expect(historyStart("year", now)).toBe("2025-07-15");
    expect(historyStart("all", now)).toBe("2010-01-01");
    expect(historyStart("2024-02-29", now)).toBe("2024-02-29");
    for (const invalid of ["", "2009-12-31", "2024-02-31", "2026-08-01", "2024-2-2", "not-a-date"])
      expect(historyStart(invalid, now)).toBe(false);
  });
  test("a failed import never leaks errors, can retry and ignores cancellation from a stale tab", async () => {
    let calls = 0;
    const controller = new AbortController();
    const job = createSyncJob(async (signal, progress, from) => {
      calls++;
      progress(7);
      if (!from) throw new Error("private diagnostic");
      await new Promise<void>((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error("cancelled"))),
      );
    }, controller.signal);
    expect(job.start()).toBe(true);
    await job.drain();
    expect(syncProgressSchema.parse(job.snapshot())).toEqual({
      id: 1,
      phase: "failed",
      reason: "unknown",
      batches: 7,
    });
    expect(job.start("2023-01-01")).toBe(true);
    expect(job.cancel(1)).toBe(false);
    expect(job.start()).toBe(false);
    expect(job.snapshot()).toEqual({ id: 2, phase: "running", batches: 7, from: "2023-01-01" });
    controller.abort();
    await job.drain();
    expect(job.snapshot().phase).toBe("cancelled");
    expect(job.start()).toBe(false);
    expect(calls).toBe(2);
  });
});
