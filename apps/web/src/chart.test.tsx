import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { MetricObservationContract } from "@zepplens/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { MetricPage, MiniBars, recentRange, SparkChart } from "./App";
import { fetchMetricSeries } from "./api";

/** Runs a describe block's tests in one IANA zone; Bun re-reads `TZ` when it changes. */
function inTimeZone(timeZone: string) {
  const previous = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = timeZone;
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
}

function observed(observedAt: string, value: number, unit = "min"): MetricObservationContract {
  return {
    metricKey: "sleep_total_minutes",
    observedAt,
    unit,
    value: { state: "observed", value },
  };
}

const sleepNights = [
  observed("2026-09-02T00:00:00.000Z", 324),
  observed("2026-09-03T00:00:00.000Z", 372),
  observed("2026-09-04T00:00:00.000Z", 330),
  observed("2026-09-07T00:00:00.000Z", 350),
  observed("2026-09-08T00:00:00.000Z", 309),
];

test("observations use timestamps and do not draw lines across missing samples", () => {
  const html = renderToStaticMarkup(
    <SparkChart
      data={[
        {
          metricKey: "heart_rate",
          observedAt: "2026-09-03T00:00:00.000Z",
          unit: "bpm",
          value: { state: "observed", value: 70 },
        },
        {
          metricKey: "heart_rate",
          observedAt: "2026-09-03T00:01:00.000Z",
          unit: "bpm",
          value: { state: "observed", value: 80 },
        },
        {
          metricKey: "heart_rate",
          observedAt: "2026-09-03T01:00:00.000Z",
          unit: "bpm",
          value: { state: "observed", value: 90 },
        },
      ]}
    />,
  );
  expect(html).not.toContain("<polyline");
  expect(html).toContain("<circle");
  expect(html).toContain("bpm");
});

describe("SparkChart range text", () => {
  test("caption and aria-label state the observed range, not a zero lower bound", () => {
    const html = renderToStaticMarkup(<SparkChart data={sleepNights} large />);
    expect(html).toContain("range 309 to 372");
    expect(html).toContain("· 309–372 min");
    expect(html).not.toContain("range 0 to");
    expect(html).not.toContain("0–372");
  });

  test("a real observed zero is reported as the lower bound", () => {
    const html = renderToStaticMarkup(
      <SparkChart
        data={[
          observed("2026-09-02T00:00:00.000Z", 0, "count"),
          observed("2026-09-03T00:00:00.000Z", 812, "count"),
        ]}
        large
      />,
    );
    expect(html).toContain("range 0 to 812");
    expect(html).toContain("· 0–812 count");
  });
});

describe("SparkChart missing reasons", () => {
  const unsupported: MetricObservationContract = {
    metricKey: "vo2_max",
    observedAt: "2026-09-04T00:00:00.000Z",
    unit: "ml/kg/min",
    value: { reason: "unsupported", state: "missing" },
  };

  test("a lone missing point names its reason instead of only saying there is no trend", () => {
    const html = renderToStaticMarkup(<SparkChart data={[unsupported]} large />);
    expect(html).toContain("Not enough observed points to draw a trend");
    expect(html).toContain("Missing, not drawn: 1 unsupported");
  });

  test("missing reasons appear in the accessible text and legend but are never drawn", () => {
    const html = renderToStaticMarkup(
      <SparkChart
        data={[
          observed("2026-09-02T00:00:00.000Z", 40, "ml/kg/min"),
          { ...unsupported, observedAt: "2026-09-03T00:00:00.000Z" },
          {
            ...unsupported,
            observedAt: "2026-09-03T12:00:00.000Z",
            value: { reason: "not_fetched", state: "missing" },
          },
          unsupported,
          observed("2026-09-05T00:00:00.000Z", 42, "ml/kg/min"),
        ]}
      />,
    );
    expect(html.match(/<circle/g)?.length).toBe(2);
    expect(html).toContain("2 observations in ml/kg/min, range 40 to 42.");
    expect(html).toContain("Missing, not drawn: 1 not fetched, 2 unsupported.");
    expect(html).toContain(
      '<p class="chart-missing">Missing, not drawn: 1 not fetched, 2 unsupported</p>',
    );
  });

  test("a series without missing points has no missing legend", () => {
    const html = renderToStaticMarkup(<SparkChart data={sleepNights} />);
    expect(html).not.toContain("Missing, not drawn");
  });
});

describe("MiniBars", () => {
  inTimeZone("UTC");
  const range = { startAt: "2026-09-01T14:00:00.000Z", endAt: "2026-09-08T14:00:00.000Z" };
  const bars = (html: string) => [...html.matchAll(/<i([^>]*)>/g)].map((match) => match[1] ?? "");
  const heightOf = (attributes: string) => attributes.match(/height:([\d.]+)%/)?.[1];

  test("expanded bars label each local day and distinguish zero from missing readings", () => {
    const html = renderToStaticMarkup(
      <MiniBars expanded data={[observed("2026-09-02T00:00:00.000Z", 0)]} range={range} />,
    );
    expect(html.match(/<time /g)).toHaveLength(7);
    expect(html).toContain('dateTime="2026-09-02"');
    expect(html).toContain("<strong>0</strong>");
    expect(html.match(/No reading/g)).toHaveLength(6);
  });

  test("renders one slot per day of the window with explicit gaps for days without data", () => {
    const html = renderToStaticMarkup(<MiniBars data={sleepNights} range={range} />);
    const slots = bars(html);
    expect(slots.length).toBe(7);
    expect(slots.map((slot) => slot.includes('class="gap"'))).toEqual([
      false,
      false,
      false,
      true,
      true,
      false,
      false,
    ]);
  });

  test("scales observed bars to the series' own range so similar nights look similar, not empty", () => {
    const slots = bars(renderToStaticMarkup(<MiniBars data={sleepNights} range={range} />));
    expect(heightOf(slots[1] ?? "")).toBe("100.0");
    expect(heightOf(slots[0] ?? "")).toBe("87.1");
    expect(heightOf(slots[6] ?? "")).toBe("83.1");
  });

  test("a real zero is drawn differently from a gap", () => {
    const html = renderToStaticMarkup(
      <MiniBars
        data={[
          observed("2026-09-02T00:00:00.000Z", 0, "count"),
          observed("2026-09-03T00:00:00.000Z", 9000, "count"),
          {
            metricKey: "steps",
            observedAt: "2026-09-04T00:00:00.000Z",
            unit: "count",
            value: { reason: "not_fetched", state: "missing" },
          },
        ]}
        range={range}
      />,
    );
    const slots = bars(html);
    expect(slots.length).toBe(7);
    expect(slots[0]).toContain('class="zero"');
    expect(slots[0]).not.toContain("gap");
    expect(heightOf(slots[1] ?? "")).toBe("100.0");
    expect(slots[2]).toContain('class="gap"');
    expect(slots.filter((slot) => slot.includes('class="gap"')).length).toBe(5);
  });

  test("no data at all renders a full week of gaps", () => {
    const slots = bars(renderToStaticMarkup(<MiniBars data={undefined} range={range} />));
    expect(slots.length).toBe(7);
    expect(slots.every((slot) => slot.includes('class="gap"'))).toBe(true);
  });
});

describe("MiniBars local calendar days across DST", () => {
  inTimeZone("Europe/Budapest");
  const bars = (html: string) => [...html.matchAll(/<i([^>]*)>/g)].map((match) => match[1] ?? "");
  const heightOf = (attributes: string) => attributes.match(/height:([\d.]+)%/)?.[1];
  /** One daily point at Budapest local midnight of each date, valued 100 + its index. */
  const dailyPoints = (dates: string[]) =>
    dates.map((date, index) => {
      const [year = 0, month = 1, dayOfMonth = 1] = date.split("-").map(Number);
      return observed(new Date(year, month - 1, dayOfMonth).toISOString(), 100 + index, "count");
    });

  test("fall-back week: every local day keeps its own bar, with no false gap", () => {
    // Overview at 00:30 on 28 Oct 2026 (CET); seven local days back is 00:30 CEST on 21 Oct.
    const range = recentRange(7, new Date("2026-10-27T23:30:00.000Z"));
    expect(range).toEqual({
      endAt: "2026-10-27T23:30:00.000Z",
      startAt: "2026-10-20T22:30:00.000Z",
    });
    const dates = ["22", "23", "24", "25", "26", "27", "28"].map((day) => `2026-10-${day}`);
    const slots = bars(renderToStaticMarkup(<MiniBars data={dailyPoints(dates)} range={range} />));
    expect(slots.length).toBe(7);
    expect(slots.some((slot) => slot.includes('class="gap"'))).toBe(false);
    expect(heightOf(slots[6] ?? "")).toBe("100.0");
  });

  test("spring-forward week: two local days never share one bar", () => {
    // Overview at 23:30 on 31 Mar 2026 (CEST); seven local days back is 23:30 CET on 24 Mar.
    const range = recentRange(7, new Date("2026-03-31T21:30:00.000Z"));
    expect(range.startAt).toBe("2026-03-24T22:30:00.000Z");
    const dates = ["25", "26", "27", "28", "29", "30", "31"].map((day) => `2026-03-${day}`);
    const data = dailyPoints(dates);
    const slots = bars(renderToStaticMarkup(<MiniBars data={data} range={range} />));
    expect(slots.length).toBe(7);
    expect(slots.some((slot) => slot.includes('class="gap"'))).toBe(false);
    // Each day's own value is drawn (106 is the 100% bar); none is replaced by the next day's.
    const heights = slots.map(heightOf);
    expect(new Set(heights).size).toBe(7);
    expect(heights[6]).toBe("100.0");
  });

  test("a day with no point stays a gap, keyed by its local date", () => {
    const range = recentRange(7, new Date("2026-10-27T23:30:00.000Z"));
    const dates = ["22", "23", "24", "26", "27", "28"].map((day) => `2026-10-${day}`);
    const slots = bars(renderToStaticMarkup(<MiniBars data={dailyPoints(dates)} range={range} />));
    expect(slots.map((slot) => slot.includes('class="gap"'))).toEqual([
      false,
      false,
      false,
      true,
      false,
      false,
      false,
    ]);
  });
});

describe("Metrics chart truncation", () => {
  const sample = (minute: number) => ({
    metricKey: "heart_rate",
    observedAt: new Date(Date.UTC(2026, 8, 7, 16, minute)).toISOString(),
    unit: "bpm",
    value: { state: "observed" as const, value: 60 + minute },
  });

  test("the client reads the truncation header", async () => {
    const respond = (truncated: string | null) => async () => {
      const response = Response.json([sample(2), sample(1)]);
      if (truncated !== null) response.headers.set("x-zepplens-truncated", truncated);
      return response;
    };
    const range = { endAt: "2026-09-07T17:00:00.000Z", limit: 2, metricKey: "heart_rate" };
    const startAt = "2026-08-31T17:00:00.000Z";
    const cut = await fetchMetricSeries({ ...range, startAt }, respond("true"));
    expect(cut.truncated).toBe(true);
    expect(cut.observations.map((item) => item.value)).toEqual([sample(1).value, sample(2).value]);
    expect((await fetchMetricSeries({ ...range, startAt }, respond("false"))).truncated).toBe(
      false,
    );
    expect((await fetchMetricSeries({ ...range, startAt }, respond(null))).truncated).toBe(false);
  });

  test("a truncated series says it shows only the newest samples", () => {
    const data = [sample(1), sample(2), sample(3)];
    const page = (truncated: boolean) =>
      renderToStaticMarkup(
        <MetricPage data={data} subtitle="" title="Heart rate" truncated={truncated} unit="bpm" />,
      );
    expect(page(true)).toContain(
      "Showing the newest 3 samples; older samples in this range were not read and are not drawn.",
    );
    expect(page(false)).not.toContain("Showing the newest");
  });
});
