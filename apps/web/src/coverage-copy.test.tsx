import { describe, expect, test } from "bun:test";
import type { CoverageIntervalContract, CoverageResponseContract } from "@zepplens/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { DataHealthView, HeartRateHero, Settings, syncStatusCopy } from "./App";
import { fetchCoverage } from "./api";

const startAt = "2026-09-01T00:00:00.000Z";
const endAt = "2026-09-04T00:00:00.000Z";
const day = 86_400_000;
const interval = (
  metricKey: string,
  from: number,
  state: CoverageIntervalContract["state"],
): CoverageIntervalContract => ({
  endAt: new Date(Date.parse(startAt) + (from + 1) * day).toISOString(),
  metricKey,
  sourceScope: "daily:UTC",
  startAt: new Date(Date.parse(startAt) + from * day).toISOString(),
  state,
});
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const read = (
  intervals: CoverageIntervalContract[],
  truncated = false,
): CoverageResponseContract => ({
  intervals,
  truncated,
});

describe("heart-rate hero copy follows coverage", () => {
  // A seven-day hero window, as the Overview asks for.
  const week = { endAt: new Date(Date.parse(startAt) + 7 * day).toISOString(), startAt };
  const render = (
    coverage: CoverageResponseContract | "error" | undefined,
    series: "error" | "loading" | "ready" = "ready",
  ) =>
    text(
      renderToStaticMarkup(
        <HeartRateHero coverage={coverage} latest={undefined} range={week} series={series} />,
      ),
    );
  const span = (from: number, to: number, state: CoverageIntervalContract["state"]) => ({
    ...interval("heart_rate", from, state),
    endAt: new Date(Date.parse(startAt) + to * day).toISOString(),
  });

  test("says fetched but empty for the whole week only when the whole week was fetched", () => {
    const html = render(read([span(0, 4, "fetched_empty"), span(3, 7, "fetched_present")]));
    expect(html).toContain(
      "Fetched for the whole last seven days, but no heart-rate samples were recorded.",
    );
    expect(html).not.toContain("not been fetched");
  });

  test("states how much of the week was fetched when only part of it was", () => {
    expect(render(read([interval("heart_rate", 6, "fetched_empty")]))).toContain(
      "Only about 1 day of the last seven days was fetched, and it holds no heart-rate samples; the rest has no successful fetch.",
    );
    expect(render(read([span(2, 5, "fetched_empty"), span(0, 2, "failed")]))).toContain(
      "Only about 3 days of the last seven days were fetched, and they hold no heart-rate samples; the rest has no successful fetch.",
    );
    expect(render(read([span(6.5, 7, "fetched_empty")]))).toContain(
      "Only less than a day of the last seven days was fetched",
    );
    // 6.9 fetched days must not round up to a claim about the whole week.
    expect(render(read([span(0.1, 7, "fetched_empty")]))).toContain(
      "Only about 6 days of the last seven days were fetched",
    );
  });

  test("a truncated coverage read gives a lower bound, not an exact count", () => {
    expect(
      render(read([span(5, 7, "fetched_empty"), span(4, 5, "fetched_empty")], true)),
    ).toContain("At least about 2 days of the last seven days were fetched");
  });

  test("says not fetched only when no fetched coverage exists", () => {
    expect(render(read([]))).toContain("This stream has not been fetched for the last seven days.");
    expect(render(read([interval("heart_rate", 0, "not_fetched")]))).toContain(
      "has not been fetched",
    );
    expect(render(read([interval("heart_rate", 0, "failed")]))).toContain(
      "Fetching this stream failed",
    );
  });

  test("does not guess while coverage or samples are unavailable", () => {
    expect(render(undefined)).toContain("Checking whether this stream was fetched");
    expect(render("error")).toContain("Coverage could not be read");
    expect(render(read([]), "error")).toContain("could not be read from the local archive");
    expect(render(read([]), "loading")).toContain("Reading heart-rate samples");
  });

  test("shows the latest sample when one exists", () => {
    const html = text(
      renderToStaticMarkup(
        <HeartRateHero
          coverage={undefined}
          latest={{
            metricKey: "heart_rate",
            observedAt: startAt,
            unit: "bpm",
            value: { state: "observed", value: 72 },
          }}
          range={week}
          series="ready"
        />,
      ),
    );
    expect(html).toContain("72");
    expect(html).toContain("bpm");
    expect(html).toContain(new Date(startAt).toLocaleString());
  });
});

describe("sync status copy reflects the last run", () => {
  const run = (status: string) => ({ completedAt: endAt, startedAt: startAt, status });

  test("only a succeeded run reads as ready", () => {
    expect(syncStatusCopy(null)).toEqual({ health: "Not fetched", sidebar: "Awaiting first sync" });
    expect(syncStatusCopy(run("succeeded")).sidebar).toBe("Local archive ready");
    expect(syncStatusCopy(run("succeeded")).health).toStartWith("Last sync succeeded");
    expect(syncStatusCopy(run("failed"))).toEqual({
      health: `Last sync failed · ${new Date(endAt).toLocaleString()}`,
      sidebar: "Last sync failed",
    });
    expect(syncStatusCopy({ completedAt: null, startedAt: startAt, status: "running" })).toEqual({
      health: `Sync running since ${new Date(startAt).toLocaleString()}`,
      sidebar: "Sync in progress",
    });
    expect(syncStatusCopy(run("partial")).sidebar).toBe("Last sync incomplete");
    expect(syncStatusCopy(run("cancelled")).sidebar).toBe("Last sync cancelled");
    for (const status of ["failed", "running", "partial", "cancelled"]) {
      expect(syncStatusCopy(run(status)).sidebar).not.toContain("ready");
      expect(syncStatusCopy(run(status)).health).not.toContain("Observed");
    }
  });
});

describe("data health coverage", () => {
  const status = {
    counts: { coverage: 3, metrics: 1, rawRecords: 1 },
    lastSync: { completedAt: endAt, startedAt: startAt, status: "failed" },
  };
  const render = (coverage: CoverageResponseContract | "error" | undefined) =>
    text(
      renderToStaticMarkup(
        <DataHealthView coverage={coverage} coverageRange={{ endAt, startAt }} status={status} />,
      ),
    );

  test("tells fetched present, fetched empty, recorded not fetched, and never fetched apart", () => {
    const html = render(
      read([
        interval("steps", 0, "fetched_present"),
        interval("steps", 1, "fetched_empty"),
        interval("vo2_max", 0, "not_fetched"),
      ]),
    );
    expect(html).toContain("Cloud fetch Last sync failed");
    expect(html).toContain("Metric points (observed values and missing markers) 1");
    expect(html).not.toContain("Normalized metrics");
    expect(html).toContain("steps 1 fetched with data · 1 fetched empty · never fetched: 1 day");
    expect(html).toContain("sleep_total_minutes Never fetched in this window");
    expect(html).toContain("heart_rate Never fetched in this window");
    expect(html).toContain("vo2_max 1 recorded not fetched · never fetched: 2 days");
    expect(html).not.toContain("Observed");
  });

  test("asks a never-synced archive to connect Zepp, and only that one", () => {
    const html = text(
      renderToStaticMarkup(
        <DataHealthView
          coverage={read([])}
          coverageRange={{ endAt, startAt }}
          status={{ counts: { coverage: 0, metrics: 0, rawRecords: 0 }, lastSync: null }}
        />,
      ),
    );
    expect(html).toContain("Connect your Zepp account");
    expect(html).toContain("zepplens setup --open");
    expect(html).toContain("Cloud fetch Not fetched");
    expect(render(read([]))).not.toContain("Connect your Zepp account");
  });

  test("states loading and errors instead of implying completeness", () => {
    expect(render(undefined)).toContain("Reading coverage…");
    expect(render("error")).toContain("Coverage could not be read.");
  });

  test("a complete read of exactly the limit is not reported as truncated", () => {
    const many = Array.from({ length: 1_000 }, (_, index) =>
      interval(`metric_${index}`, 0, "fetched_present"),
    );
    const html = render(read(many));
    expect(html).not.toContain("only the newest were read");
    expect(html).not.toContain("Only the oldest");
  });

  test("a truncated newest-first read counts the recent days and says what it left out", () => {
    // Newest-first, cut off inside day 1: days 1–3 are fully read, day 0 was not read at all.
    const newest = [
      interval("steps", 2, "fetched_present"),
      interval("heart_rate", 2, "fetched_empty"),
      interval("steps", 1, "fetched_present"),
      interval("heart_rate", 1, "fetched_empty"),
      interval("steps", 0, "fetched_present"),
    ];
    const html = render(read(newest, true));
    const readFrom = new Date(Date.parse(startAt) + day).toLocaleString();
    expect(html).toContain("steps 2 fetched with data distance_meters");
    expect(html).toContain("heart_rate 2 fetched empty More than");
    expect(html).not.toContain("never fetched: 1 day");
    expect(html).toContain(
      `More than 1000 coverage intervals fall in this window, so only the newest were read: the counts cover ${readFrom} onward, and earlier time is not counted as never fetched.`,
    );
  });
});

describe("settings network exposure", () => {
  const render = (network: Parameters<typeof Settings>[0]["network"]) =>
    text(renderToStaticMarkup(<Settings network={network} theme="light" />));

  test("renders the server's actual exposure", () => {
    expect(render({ exposure: "loopback" })).toContain("Network Loopback only");
    expect(render({ exposure: "lan" })).toContain("Network Local network, without authentication");
    expect(render({ exposure: "lan" })).not.toContain("Loopback only");
    expect(render(undefined)).toContain("Network Unknown");
  });
});

describe("coverage client", () => {
  test("sends a bounded query and validates the response shape", async () => {
    const result = await fetchCoverage(
      { endAt, limit: 1_000, metricKey: "heart_rate", startAt },
      async (url) => {
        expect(String(url)).toBe(
          `/api/v1/coverage?startAt=${encodeURIComponent(startAt)}&endAt=${encodeURIComponent(endAt)}&limit=1000&metricKey=heart_rate`,
        );
        return Response.json({
          intervals: [interval("heart_rate", 0, "fetched_empty")],
          truncated: true,
        });
      },
    );
    expect(result.intervals[0]?.state).toBe("fetched_empty");
    expect(result.truncated).toBe(true);
    await fetchCoverage({ endAt, limit: 10, order: "desc", startAt }, async (url) => {
      expect(new URL(String(url), "http://127.0.0.1").searchParams.get("order")).toBe("desc");
      return Response.json({ intervals: [], truncated: false });
    });
    await expect(
      fetchCoverage({ endAt, limit: 10, startAt }, async () =>
        Response.json({
          intervals: [{ ...interval("steps", 0, "fetched_empty"), state: "zero" }],
          truncated: false,
        }),
      ),
    ).rejects.toThrow();
    await expect(
      fetchCoverage({ endAt, limit: 10, startAt }, async () => new Response("no", { status: 400 })),
    ).rejects.toThrow("status 400");
  });
});
