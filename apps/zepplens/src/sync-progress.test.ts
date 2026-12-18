import { describe, expect, test } from "bun:test";
import { createSyncProgressReporter } from "./sync-progress";

function terminal(isTTY: boolean) {
  const writes: string[] = [];
  return { isTTY, writes, write: (text: string) => writes.push(text) };
}

describe("createSyncProgressReporter", () => {
  test("stays silent when output is not a terminal", () => {
    const stream = terminal(false);
    const reporter = createSyncProgressReporter(stream);
    reporter.update(1, { reachedDate: "2026-12-01" });
    reporter.done();
    expect(stream.writes).toEqual([]);
  });

  test("stays silent for JSON output", () => {
    const stream = terminal(true);
    const reporter = createSyncProgressReporter(stream, { json: true });
    reporter.update(1, { reachedDate: "2026-12-01" });
    reporter.done();
    expect(stream.writes).toEqual([]);
  });

  test("rewrites one line with the earliest date reached and ends it", () => {
    const stream = terminal(true);
    let time = 0;
    const reporter = createSyncProgressReporter(stream, { now: () => time });
    reporter.update(1, { reachedDate: "2026-12-10" });
    time = 1000;
    reporter.update(2, { reachedDate: "2019-03-14" });
    time = 2000;
    reporter.update(3, { reachedDate: "2026-12-12" });
    reporter.done();
    expect(stream.writes[0]).toBe(
      "\r\x1b[2KSyncing… 1 batch saved · back to 2026-12-10 · Ctrl+C stops and keeps progress",
    );
    expect(stream.writes.at(-2)).toBe(
      "\r\x1b[2KSyncing… 3 batches saved · back to 2019-03-14 · Ctrl+C stops and keeps progress",
    );
    expect(stream.writes.at(-1)).toBe("\n");
  });

  test("throttles redraws but always shows the final count", () => {
    const stream = terminal(true);
    const reporter = createSyncProgressReporter(stream, { now: () => 0 });
    for (let count = 1; count <= 50; count += 1) reporter.update(count, {});
    reporter.done();
    expect(stream.writes).toEqual([
      "\r\x1b[2KSyncing… 1 batch saved · Ctrl+C stops and keeps progress",
      "\r\x1b[2KSyncing… 50 batches saved · Ctrl+C stops and keeps progress",
      "\n",
    ]);
  });

  test("writes nothing when no batch was committed", () => {
    const stream = terminal(true);
    createSyncProgressReporter(stream).done();
    expect(stream.writes).toEqual([]);
  });
});
