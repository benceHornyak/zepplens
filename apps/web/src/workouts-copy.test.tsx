import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Workout, WorkoutPage } from "@zepplens/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { useHistoryRange } from "./components/RangeControl";
import { ArchiveClock } from "./lib/archive-clock";
import { Workouts, workoutCoverageCopy } from "./Workouts";

const range = { startAt: "2026-09-19T00:00:00.000Z", endAt: "2026-10-19T09:00:01.000Z" };
const synced = "2026-10-19T09:00:00.000Z";
const workout: Workout = {
  id: "a".repeat(64),
  startedAt: "2026-10-18T07:30:00.000Z",
  endedAt: "2026-10-18T08:00:00.000Z",
  sport: "1",
  durationSeconds: 1800,
  distanceMeters: 4000,
  caloriesKcal: 250,
  averageHeartRate: 128,
  maximumHeartRate: 134,
  ascentMeters: 30,
  descentMeters: 28,
  detailState: "fetched",
  detailHeartRate: null,
};
const page = (state: WorkoutPage["state"], fetchedUntil: string | null, items: Workout[] = []) => ({
  fetchedUntil,
  items,
  nextOffset: null,
  state,
});

function renderPage(data: WorkoutPage) {
  const client = new QueryClient();
  client.setQueryData(["workouts", range.startAt, range.endAt], {
    items: data.items,
    incomplete: data.fetchedUntil !== range.endAt,
    coverage: data,
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Workouts range={range} />
    </QueryClientProvider>,
  );
}

describe("workout page coverage copy", () => {
  test("a window ending after a zero-workout sync reads empty only through the sync", () => {
    const html = renderPage(page("partially_fetched", synced));
    expect(html).toContain(
      `No workouts through ${new Date(synced).toLocaleString()}. Anything later has not been fetched yet.`,
    );
    expect(html).not.toContain("No workouts in this range.");
    expect(html).not.toContain("This entire range has not been fetched yet.");
  });

  test("a stale sync never makes the unsynced tail read empty", () => {
    const copy = workoutCoverageCopy(
      page("partially_fetched", "2026-09-04T00:00:00.000Z"),
      "2026-10-19T00:00:00.000Z",
    );
    expect(copy).toContain(
      `No workouts through ${new Date("2026-09-04T00:00:00.000Z").toLocaleString()}.`,
    );
    expect(copy).not.toContain("in this range");
  });

  test("says the whole range is empty or unfetched only when that is what coverage shows", () => {
    expect(renderPage(page("fetched_empty", range.endAt))).toContain("No workouts in this range.");
    expect(renderPage(page("not_fetched", null))).toContain(
      "This entire range has not been fetched yet.",
    );
  });

  test("listed workouts note when the rest of the window was not fetched", () => {
    const html = renderPage(page("fetched_present", synced, [workout]));
    expect(html).toContain("Sport code 1");
    expect(html).toContain(
      `Fetched through ${new Date(synced).toLocaleString()}. Anything later has not been fetched yet.`,
    );
    expect(workoutCoverageCopy(page("fetched_present", range.endAt, [workout]), range.endAt)).toBe(
      null,
    );
    expect(workoutCoverageCopy(page("fetched_present", null, [workout]), range.endAt)).toBe(
      "Parts of this range have not been fetched yet, so this list may be incomplete.",
    );
  });
});

test("only offers another page when the truncated read can move back in time", () => {
  function Pager({ boundary }: { boundary: "start" | "end" | "middle" }) {
    const { range, pagination } = useHistoryRange(7, "Metric date range");
    return pagination(
      boundary === "middle"
        ? new Date(Date.parse(range.endAt) - 1).toISOString()
        : boundary === "start"
          ? range.startAt
          : range.endAt,
    );
  }
  expect(renderToStaticMarkup(<Pager boundary="middle" />)).toContain("Earlier");
  expect(renderToStaticMarkup(<Pager boundary="start" />)).toBe("");
  expect(renderToStaticMarkup(<Pager boundary="end" />)).toBe("");
});

test("relative windows honor the most recent dashboard refresh", () => {
  function Window() {
    const { range } = useHistoryRange(7, "Date");
    return <span>{range.endAt}</span>;
  }
  const refreshedAt = new Date("2099-01-02T10:00:00.000Z");
  expect(
    renderToStaticMarkup(
      <ArchiveClock.Provider value={{ refreshedAt }}>
        <Window />
      </ArchiveClock.Provider>,
    ),
  ).toContain(refreshedAt.toISOString());
});
