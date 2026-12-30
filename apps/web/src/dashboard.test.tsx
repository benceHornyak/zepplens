import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { MetricObservationContract } from "@zepplens/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { App, MetricPage, Settings, SparkChart } from "./App";
import {
  ApiError,
  fetchCoverage,
  fetchMetricSeries,
  fetchStatus,
  fetchWorkouts,
  getApiToken,
  setApiToken,
} from "./api";
import { RangeControl } from "./components/RangeControl";
import { rangeHeading } from "./lib/time";
import { metricLabels } from "./pages/Metrics";
import { statusQueryOptions } from "./queries";

const browserGlobals = ["location", "localStorage", "sessionStorage", "matchMedia"] as const;

function setupBrowser(
  pathname: string,
  storageSpies?: { localSet: string[]; sessionSet: string[] },
) {
  const globals = globalThis as Record<string, unknown>;
  globals.location = new URL(`http://127.0.0.1:43921${pathname}`);
  globals.localStorage = {
    getItem: () => null,
    setItem: (key: string) => {
      storageSpies?.localSet.push(key);
    },
  };
  globals.sessionStorage = {
    getItem: () => null,
    setItem: (key: string) => {
      storageSpies?.sessionSet.push(key);
    },
  };
  globals.matchMedia = () => ({ matches: false });
}

function renderAt(pathname: string, client = new QueryClient()) {
  setupBrowser(pathname);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>,
  );
}

function observed(
  metricKey: string,
  observedAt: string,
  value: number,
  unit = "min",
): MetricObservationContract {
  return {
    metricKey,
    observedAt,
    unit,
    value: { state: "observed", value },
  };
}

afterEach(() => {
  setSystemTime();
  setApiToken(null);
  for (const name of browserGlobals) delete (globalThis as Record<string, unknown>)[name];
});

describe("MetricPage loading and error states", () => {
  test("renders a loading status instead of HonestEmpty or SparkChart empty state", () => {
    const html = renderToStaticMarkup(
      <MetricPage
        data={undefined}
        status="loading"
        subtitle="Observed values remain separate from gaps."
        title="Daily movement"
        truncated={false}
        unit="steps"
      />,
    );
    expect(html).toContain('role="status"');
    expect(html).toContain("Reading metric archive");
    expect(html).not.toContain("No observations in this range");
    expect(html).not.toContain("Not enough observed points to draw a trend");
  });

  test("renders an alert with Retry button on error instead of HonestEmpty", () => {
    const html = renderToStaticMarkup(
      <MetricPage
        data={undefined}
        onRetry={() => undefined}
        status="error"
        subtitle="Observed values remain separate from gaps."
        title="Daily movement"
        truncated={false}
        unit="steps"
      />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Retry");
    expect(html).not.toContain("No observations in this range");
    expect(html).not.toContain("Not enough observed points to draw a trend");
  });

  test("defaults status to ready and renders HonestEmpty only when ready with no data", () => {
    const html = renderToStaticMarkup(
      <MetricPage
        data={[]}
        subtitle="Observed values remain separate from gaps."
        title="Daily movement"
        truncated={false}
        unit="steps"
      />,
    );
    expect(html).toContain("No observations in this range");
    expect(html).not.toContain("Reading metric archive");
  });
});

describe("SparkChart aspect ratio and Y-axis ticks", () => {
  const sampleData = [
    observed("sleep_total_minutes", "2026-09-02T00:00:00.000Z", 320, "min"),
    observed("sleep_total_minutes", "2026-09-03T00:00:00.000Z", 400, "min"),
  ];

  test("uses proportional viewBox without preserveAspectRatio=none and renders Y-axis ticks", () => {
    const compact = renderToStaticMarkup(<SparkChart data={sampleData} />);
    const large = renderToStaticMarkup(<SparkChart data={sampleData} large />);

    for (const html of [compact, large]) {
      expect(html).not.toContain('preserveAspectRatio="none"');
      expect(html).toContain('preserveAspectRatio="xMidYMid meet"');
      expect(html).not.toContain("<polyline");
      expect(html).toContain('class="axis-tick"');
      expect(html).toContain(">0</text>");
      expect(html).toContain(">200</text>");
      expect(html).toContain(">400</text>");
    }
    expect(compact).toContain('viewBox="0 0 640 160"');
    expect(large).toContain('viewBox="0 0 640 240"');
  });
});

describe("first-run guidance", () => {
  const counts = { coverage: 0, metrics: 0, rawRecords: 0 };

  test("the overview of a never-synced archive points to setup and the public demo", () => {
    const client = new QueryClient();
    client.setQueryData(["status"], { counts, lastSync: null });
    const html = renderAt("/", client);
    expect(html).toContain("Connect your Zepp account");
    expect(html).toContain("<code>zepplens setup --open</code>");
    expect(html).toContain('href="https://bencehornyak.github.io/zepplens/demo.html"');
    expect(html).toContain('rel="noreferrer"');
  });

  test("the overview of a synced archive shows no setup prompt", () => {
    const client = new QueryClient();
    client.setQueryData(["status"], {
      counts,
      lastSync: {
        completedAt: "2026-09-01T10:01:00.000Z",
        startedAt: "2026-09-01T10:00:00.000Z",
        status: "succeeded",
      },
    });
    expect(renderAt("/", client)).not.toContain("Connect your Zepp account");
  });
});

describe("navigation icons and CSS accessibility fixes", () => {
  test("renders 7 distinct aria-hidden SVG icons in the sidebar nav", () => {
    const html = renderAt("/");
    const buttons = [...html.matchAll(/<button[^>]*class="nav-item[^"]*"[^>]*>(.*?)<\/button>/g)];
    expect(buttons.length).toBe(7);

    const svgs = buttons.map((match) => match[1]?.match(/<svg[^>]*>.*?<\/svg>/)?.[0] ?? "");
    for (const svg of svgs) {
      expect(svg).toContain('aria-hidden="true"');
      expect(svg).toContain('class="nav-icon"');
    }
    expect(new Set(svgs).size).toBe(7);
    expect(html).not.toContain("nav-dot");
  });

  test("styles.css has no font-size: 0, fixes #metric-select ink color, and covers focus-visible", () => {
    const css = readFileSync(join(import.meta.dir, "styles.css"), "utf8");
    expect(css).not.toMatch(/font-size\s*:\s*0(?:px|rem|em|%)?\s*[;}]/);
    expect(css).not.toContain("var(--text)");

    const metricSelectBlock = css.match(/#metric-select\s*\{[^}]*\}/)?.[0] ?? "";
    expect(metricSelectBlock).toContain("color: var(--ink)");

    expect(css).toContain("select:focus-visible");
    expect(css).toContain("summary:focus-visible");
    expect(css).toContain("input:focus-visible");
  });
});

describe("date-range controls", () => {
  test("RangeControl marks the active period with aria-pressed and formats headings", () => {
    const html = renderToStaticMarkup(
      <RangeControl label="Metric date range" onChange={() => undefined} value={30} />,
    );
    expect(html).toContain("<fieldset");
    expect(html).toContain('aria-label="Metric date range"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain(">7 days</button>");
    expect(html).toContain(">30 days</button>");
    expect(html).toContain(">90 days</button>");

    expect(rangeHeading(7)).toBe("Last seven days");
    expect(rangeHeading(30)).toBe("Last 30 days");
    expect(rangeHeading(90)).toBe("Last 90 days");
  });

  test("Metrics, Sleep, Workouts, and Data health render range controls with expected defaults", () => {
    const metricsHtml = renderAt("/metrics");
    expect(metricsHtml).toContain("Last seven days");
    expect(metricsHtml).toMatch(/aria-pressed="true"[^>]*>7 days<\/button>/);

    const sleepHtml = renderAt("/sleep");
    expect(sleepHtml).toContain("Last seven days");
    expect(sleepHtml).toMatch(/aria-pressed="true"[^>]*>7 days<\/button>/);

    const workoutsHtml = renderAt("/workouts");
    expect(workoutsHtml).toContain("Last 30 days");
    expect(workoutsHtml).toMatch(/aria-pressed="true"[^>]*>30 days<\/button>/);

    const healthHtml = renderAt("/health");
    expect(healthHtml).toContain("Last 30 days, per metric");
    expect(healthHtml).toMatch(/aria-pressed="true"[^>]*>30 days<\/button>/);
  });
});

describe("expanded daily metrics and Sleep stages panel", () => {
  test("metricLabels keeps steps first and exposes all daily and sleep stage metrics", () => {
    const keys = Object.keys(metricLabels);
    expect(keys[0]).toBe("steps");
    expect(metricLabels.steps).toEqual({ label: "Daily movement", unit: "steps" });
    expect(metricLabels.distance_meters).toEqual({ label: "Distance", unit: "m" });
    expect(metricLabels.active_calories_kcal).toEqual({ label: "Active calories", unit: "kcal" });
    expect(metricLabels.sleep_deep_minutes).toEqual({ label: "Sleep deep", unit: "min" });
    expect(metricLabels.sleep_light_minutes).toEqual({ label: "Sleep light", unit: "min" });
    expect(metricLabels.sleep_awake_minutes).toEqual({ label: "Sleep awake", unit: "min" });
    expect(metricLabels.heart_rate?.label).toBe("Heart rate");
    expect(metricLabels.resting_heart_rate?.label).toBe("Resting heart rate");
    expect(metricLabels.hrv_ms?.label).toBe("Sleep HRV");
    expect(metricLabels.readiness_score?.label).toBe("Readiness");
    expect(metricLabels.training_load?.label).toBe("Training load");
    expect(metricLabels.body_weight_kg?.label).toBe("Body weight");
    expect(metricLabels.vo2_max?.label).toBe("VO₂ max");
    expect(metricLabels.recovery_time_hours?.label).toBe("Recovery time");
    expect(metricLabels.body_charge?.label).toBe("Body charge");

    const metricsHtml = renderAt("/metrics");
    expect(metricsHtml).toContain('value="distance_meters"');
    expect(metricsHtml).toContain('value="active_calories_kcal"');
    expect(metricsHtml).toContain('value="sleep_deep_minutes"');
    expect(metricsHtml).toContain('value="sleep_light_minutes"');
    expect(metricsHtml).toContain('value="sleep_awake_minutes"');
  });

  test("Sleep page renders Sleep stages panel with observed values, missing markers, and honest empties", () => {
    setSystemTime(new Date("2026-09-08T12:00:00.000Z"));
    const client = new QueryClient();
    const loadingHtml = renderAt("/sleep", client);
    expect(loadingHtml).toContain("Sleep archive");
    expect(loadingHtml).toContain("Sleep stages");
    expect(loadingHtml).toContain("Reading stage archive");

    const queries = client.getQueryCache().getAll();
    const keyFor = (metricKey: string) =>
      queries.find((q) => q.queryKey[0] === "metrics" && q.queryKey[1] === metricKey)?.queryKey;

    const deepKey = keyFor("sleep_deep_minutes");
    const lightKey = keyFor("sleep_light_minutes");
    const awakeKey = keyFor("sleep_awake_minutes");
    expect(deepKey).toBeDefined();
    expect(lightKey).toBeDefined();
    expect(awakeKey).toBeDefined();

    if (deepKey) {
      client.setQueryData(deepKey, {
        observations: [
          observed("sleep_deep_minutes", "2026-09-02T00:00:00.000Z", 84, "min"),
          observed("sleep_deep_minutes", "2026-09-03T00:00:00.000Z", 96, "min"),
        ],
        truncated: false,
      });
    }
    if (lightKey) {
      client.setQueryData(lightKey, {
        observations: [
          {
            metricKey: "sleep_light_minutes",
            observedAt: "2026-09-03T00:00:00.000Z",
            unit: "min",
            value: { reason: "not_provided", state: "missing" },
          },
        ],
        truncated: false,
      });
    }
    if (awakeKey) {
      client.setQueryData(awakeKey, {
        observations: [observed("sleep_awake_minutes", "2026-09-03T00:00:00.000Z", 0, "min")],
        truncated: false,
      });
    }

    const html = renderAt("/sleep", client);
    expect(html).toContain("Deep sleep");
    expect(html).toContain("<strong>96</strong>");
    expect(html).toContain("2 observed nights");

    expect(html).toContain("Light sleep");
    expect(html).toContain("<strong>—</strong>");
    expect(html).toContain("Missing, not drawn: 1 not provided");

    expect(html).toContain("Awake");
    expect(html).toContain("<strong>0</strong>");
    expect(html).toContain("1 observed night");
  });

  test("Sleep stages panel renders honest empty and error states without drawing zeros", async () => {
    setSystemTime(new Date("2026-09-08T12:00:00.000Z"));
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    });
    renderAt("/sleep", client);

    const queries = client.getQueryCache().getAll();
    const deepQuery = queries.find(
      (q) => q.queryKey[0] === "metrics" && q.queryKey[1] === "sleep_deep_minutes",
    );
    const lightQuery = queries.find(
      (q) => q.queryKey[0] === "metrics" && q.queryKey[1] === "sleep_light_minutes",
    );
    expect(deepQuery).toBeDefined();
    expect(lightQuery).toBeDefined();

    if (deepQuery) {
      client.setQueryData(deepQuery.queryKey, { observations: [], truncated: false });
    }
    if (lightQuery) {
      await client
        .fetchQuery({
          queryFn: async () => {
            throw new ApiError(500);
          },
          queryKey: lightQuery.queryKey,
          retry: false,
        })
        .catch(() => undefined);
    }

    const html = renderAt("/sleep", client);
    expect(html).toContain("Not fetched or not provided in this range.");
    expect(html).toContain("Could not read light sleep observations.");
    expect(html).toContain("Retry");
  });
});

describe("in-memory bearer token authentication and 401 unlock gate", () => {
  test("setApiToken attaches Authorization Bearer header in memory without persisting to storage", async () => {
    const spies = { localSet: [] as string[], sessionSet: [] as string[] };
    setupBrowser("/", spies);

    expect(getApiToken()).toBeNull();
    setApiToken("test-only-token");
    expect(getApiToken()).toBe("test-only-token");
    expect(spies.localSet).toEqual([]);
    expect(spies.sessionSet).toEqual([]);

    const capturedHeaders: Record<string, string>[] = [];
    const recordHeaders = (init?: RequestInit) => {
      capturedHeaders.push((init?.headers ?? {}) as Record<string, string>);
    };

    await fetchStatus(async (_url, init) => {
      recordHeaders(init);
      return Response.json({ counts: { coverage: 0, metrics: 0, rawRecords: 0 }, lastSync: null });
    });
    await fetchMetricSeries(
      {
        endAt: "2026-09-04T00:00:00.000Z",
        limit: 10,
        metricKey: "steps",
        startAt: "2026-09-01T00:00:00.000Z",
      },
      async (_url, init) => {
        recordHeaders(init);
        return Response.json([]);
      },
    );
    await fetchCoverage(
      {
        endAt: "2026-09-04T00:00:00.000Z",
        limit: 10,
        startAt: "2026-09-01T00:00:00.000Z",
      },
      async (_url, init) => {
        recordHeaders(init);
        return Response.json({ intervals: [], truncated: false });
      },
    );
    await fetchWorkouts(
      {
        endAt: "2026-09-04T00:00:00.000Z",
        limit: 10,
        startAt: "2026-09-01T00:00:00.000Z",
      },
      async (_url, init) => {
        recordHeaders(init);
        return Response.json({
          fetchedUntil: null,
          items: [],
          nextOffset: null,
          state: "not_fetched",
        });
      },
    );

    expect(capturedHeaders.length).toBe(4);
    for (const headers of capturedHeaders) {
      expect(headers.authorization).toBe("Bearer test-only-token");
      expect(headers.accept).toBe("application/json");
    }

    setApiToken(null);
    expect(getApiToken()).toBeNull();
    await fetchStatus(async (_url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers.authorization).toBeUndefined();
      return Response.json({ counts: { coverage: 0, metrics: 0, rawRecords: 0 }, lastSync: null });
    });
  });

  test("renders the accessible token unlock gate when status fails with ApiError(401)", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    });
    await expect(
      client.fetchQuery(
        statusQueryOptions(async () => new Response("Unauthorized", { status: 401 })),
      ),
    ).rejects.toBeInstanceOf(ApiError);

    const html = renderAt("/", client);
    expect(html).toContain("Unlock local archive");
    expect(html).toContain("<form");
    expect(html).toContain('type="password"');
    expect(html).toContain('type="submit"');
    expect(html).toContain("Authentication required");
    expect(html).not.toContain("Your signals,");
  });

  test("Settings shows a Clear token button only when an in-memory token is active", () => {
    const withoutToken = renderToStaticMarkup(
      <Settings network={{ exposure: "lan" }} theme="light" />,
    );
    expect(withoutToken).not.toContain("Clear token");

    setApiToken("test-only-token");
    const withToken = renderToStaticMarkup(
      <Settings network={{ exposure: "lan" }} theme="light" />,
    );
    expect(withToken).toContain("Clear token");
    expect(withToken).toContain("Active in memory");
    expect(withToken).toContain("Local network, bearer token active");
  });
});

describe("route-scoped queries", () => {
  test("rendering /settings does not register any metric, coverage, or workout queries", () => {
    const client = new QueryClient();
    renderAt("/settings", client);
    const keys = client
      .getQueryCache()
      .getAll()
      .map((query) => query.queryKey);
    expect(keys).toEqual([["status"]]);
    expect(keys.some((key) => key[0] === "metrics")).toBe(false);
  });

  test("rendering /overview registers only overview metric queries", () => {
    const client = new QueryClient();
    renderAt("/", client);
    const metricKeys = client
      .getQueryCache()
      .getAll()
      .filter((query) => query.queryKey[0] === "metrics")
      .map((query) => query.queryKey[1])
      .sort();
    expect(metricKeys).toEqual(["heart_rate", "sleep_total_minutes", "steps"]);
  });

  test("rendering /metrics registers only the selected metric query", () => {
    const client = new QueryClient();
    renderAt("/metrics", client);
    const metricKeys = client
      .getQueryCache()
      .getAll()
      .filter((query) => query.queryKey[0] === "metrics")
      .map((query) => query.queryKey[1]);
    expect(metricKeys).toEqual(["steps"]);
  });

  test("rendering /sleep registers sleep total and stage queries only", () => {
    const client = new QueryClient();
    renderAt("/sleep", client);
    const metricKeys = client
      .getQueryCache()
      .getAll()
      .filter((query) => query.queryKey[0] === "metrics")
      .map((query) => query.queryKey[1])
      .sort();
    expect(metricKeys).toEqual([
      "sleep_awake_minutes",
      "sleep_deep_minutes",
      "sleep_light_minutes",
      "sleep_total_minutes",
    ]);
  });

  test("rendering /workouts registers only workout queries and no metric queries", () => {
    const client = new QueryClient();
    renderAt("/workouts", client);
    const roots = client
      .getQueryCache()
      .getAll()
      .map((query) => query.queryKey[0]);
    expect(roots).toContain("status");
    expect(roots).toContain("workouts");
    expect(roots).not.toContain("metrics");
  });
});
