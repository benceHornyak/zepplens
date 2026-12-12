import { describe, expect, test } from "bun:test";
import type { HealthCoverageReadModel, HealthReadModel } from "@zepplens/application";
import { startDashboardServer } from "./dashboard-server";

const query: HealthReadModel & HealthCoverageReadModel = {
  coverage: () => [],
  workouts: () => ({
    fetchedUntil: "2026-09-04T00:00:00.000Z",
    items: [],
    nextOffset: null,
    state: "fetched_empty",
  }),
  workout: () => null,
  metricSeries: (input) => [
    {
      metricKey: input.metricKey,
      observedAt: input.startAt,
      unit: "count",
      value: { state: "observed", value: 0 },
    },
  ],
  status: () => ({
    counts: { coverage: 1, metrics: 2, rawRecords: 3 },
    lastSync: null,
  }),
};

describe("startDashboardServer", () => {
  test("a guided launch can bind a fresh loopback port while the usual port remains occupied", async () => {
    const first = await startOnRandomPort();
    try {
      const options = { html: "local", port: Number(first.url.port), query };
      expect(() => startDashboardServer(options)).toThrow("unavailable");
      const second = startDashboardServer({ ...options, fallbackToFreePort: true });
      try {
        expect(second.url.hostname).toBe("127.0.0.1");
        expect(second.url.port).not.toBe(first.url.port);
        expect((await fetch(second.url)).status).toBe(200);
        expect((await fetch(second.url, { headers: { origin: first.url.origin } })).status).toBe(
          403,
        );
      } finally {
        second.stop();
      }
    } finally {
      first.stop();
    }
  });
  test("serves bounded workout queries and rejects invalid ranges", async () => {
    const server = await startOnRandomPort();
    try {
      const response = await fetch(
        `${server.url}api/v1/workouts?startAt=2026-09-01T00:00:00.000Z&endAt=2026-09-04T00:00:00.000Z&limit=20`,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        fetchedUntil: "2026-09-04T00:00:00.000Z",
        items: [],
        nextOffset: null,
        state: "fetched_empty",
      });
      expect((await fetch(`${server.url}api/v1/workouts?limit=1000`)).status).toBe(400);
      expect((await fetch(`${server.url}api/v1/workouts/${"a".repeat(64)}`)).status).toBe(404);
    } finally {
      server.stop();
    }
  });
  test("serves versioned read-only APIs and SPA fallback on loopback", async () => {
    const server = await startOnRandomPort();
    try {
      const status = await fetch(`${server.url}api/v1/status`);
      expect(status.status).toBe(200);
      expect(status.headers.get("cache-control")).toBe("no-store");
      expect(status.headers.get("x-zepplens-api-version")).toBe("1");
      expect(await status.json()).toEqual({
        counts: { coverage: 1, metrics: 2, rawRecords: 3 },
        lastSync: null,
        network: { exposure: "loopback" },
      });

      const metrics = await fetch(
        `${server.url}api/v1/metrics/steps?startAt=2026-09-01T00%3A00%3A00.000Z&endAt=2026-09-02T00%3A00%3A00.000Z&limit=20`,
      );
      expect(metrics.status).toBe(200);
      expect(await metrics.json()).toEqual([
        {
          metricKey: "steps",
          observedAt: "2026-09-01T00:00:00.000Z",
          unit: "count",
          value: { state: "observed", value: 0 },
        },
      ]);

      const page = await fetch(`${server.url}sleep/session-1`);
      expect(page.status).toBe(200);
      expect(page.headers.get("cache-control")).toBe("no-cache");
      expect(await page.text()).toContain("<main>dashboard</main>");
    } finally {
      server.stop();
    }
  });

  test("rejects unsafe hosts, cross-origin requests, mutations, and invalid bounds", async () => {
    const server = await startOnRandomPort();
    try {
      expect(
        (
          await fetch(`${server.url}api/v1/status`, {
            headers: { host: "attacker.example" },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(`${server.url}api/v1/status`, {
            headers: { origin: "https://attacker.example" },
          })
        ).status,
      ).toBe(403);
      expect((await fetch(`${server.url}api/v1/status`, { method: "POST" })).status).toBe(405);
      expect(
        (await fetch(`${server.url}api/v1/metrics/steps?startAt=x&endAt=y&limit=20000`)).status,
      ).toBe(400);
      expect((await fetch(`${server.url}api/v1/unknown`)).status).toBe(404);
    } finally {
      server.stop();
    }
  });

  test("adds the CSP nonce only to the document script tag", async () => {
    const server = await startOnRandomPort(
      '<!doctype html><script type="module">const nested = \'<script src="chunk.js"></script>\';</script>',
    );
    try {
      const page = await fetch(server.url);
      const body = await page.text();
      expect(body.match(/nonce="[a-f0-9]+"/g)).toHaveLength(1);
      expect(body).toContain("const nested = '<script src=\"chunk.js\"></script>'");
    } finally {
      server.stop();
    }
  });

  test("allows only declared local-interface hosts in explicit all-interface mode", async () => {
    const server = await startOnRandomPort("<!doctype html><main>dashboard</main>", {
      allowedHosts: ["127.0.0.1", "192.168.1.50"],
      hostname: "0.0.0.0",
    });
    const port = server.url.port;
    try {
      const lanAuthority = `192.168.1.50:${port}`;
      expect(
        (
          await fetch(`${server.url}api/v1/status`, {
            headers: { host: lanAuthority, origin: `http://${lanAuthority}` },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await fetch(`${server.url}api/v1/status`, {
            headers: { host: `attacker.example:${port}` },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(`${server.url}api/v1/status`, {
            headers: { host: lanAuthority, origin: "https://attacker.example" },
          })
        ).status,
      ).toBe(403);
    } finally {
      server.stop();
    }
  });

  test("answers unknown but well-formed metric keys with 404 instead of empty data", async () => {
    const server = await startOnRandomPort();
    try {
      for (const key of ["not_a_metric", "heart_rate_bpm"]) {
        const response = await fetch(`${server.url}api/v1/metrics/${key}?${week}`);
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ error: "unknown_metric" });
        expectJsonHeaders(response);
      }
      expect((await fetch(`${server.url}api/v1/metrics/not_a_metric`)).status).toBe(404);
      const malformed = await fetch(`${server.url}api/v1/metrics/Steps?${week}`);
      expect(malformed.status).toBe(400);
      expect(await malformed.json()).toEqual({ error: "invalid_metric_query" });
      expect((await fetch(`${server.url}api/v1/metrics/heart_rate?${week}`)).status).toBe(200);
    } finally {
      server.stop();
    }
  });

  test("caps metric ranges at 366 days", async () => {
    const server = await startOnRandomPort();
    try {
      const capped = await fetch(
        `${server.url}api/v1/metrics/steps?startAt=2025-01-01T00:00:00.000Z&endAt=2026-01-02T00:00:00.000Z`,
      );
      expect(capped.status).toBe(200);
      const tooLong = await fetch(
        `${server.url}api/v1/metrics/steps?startAt=2025-01-01T00:00:00.000Z&endAt=2026-02-05T00:00:00.000Z`,
      );
      expect(tooLong.status).toBe(400);
      expect(await tooLong.json()).toEqual({ error: "invalid_metric_query" });
    } finally {
      server.stop();
    }
  });

  test("parses workout and status queries as strictly as metric queries", async () => {
    const server = await startOnRandomPort();
    try {
      const workouts = `${server.url}api/v1/workouts?${week}`;
      expect((await fetch(`${workouts}&limit=010&offset=0`)).status).toBe(200);
      for (const suffix of [
        "&limit=0x10",
        "&limit=1e1",
        "&limit=%2010",
        "&offset=1e2",
        "&limit=5&limit=50",
        "&startAt=2026-09-02T00:00:00.000Z",
        "&foo=1",
      ]) {
        const response = await fetch(workouts + suffix);
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: "invalid_workout_query" });
      }
      const status = await fetch(`${server.url}api/v1/status?x=1`);
      expect(status.status).toBe(400);
      expect(await status.json()).toEqual({ error: "invalid_status_query" });
      expectJsonHeaders(status);
      const detail = await fetch(`${server.url}api/v1/workouts/${"a".repeat(64)}?x=1`);
      expect(detail.status).toBe(400);
      expect(await detail.json()).toEqual({ error: "invalid_workout_query" });
    } finally {
      server.stop();
    }
  });

  test("issues a fresh CSP nonce for every HTML response", async () => {
    const server = await startOnRandomPort('<!doctype html><script type="module">1</script>');
    try {
      const nonces = new Set<string>();
      for (let index = 0; index < 3; index += 1) {
        const page = await fetch(server.url);
        const header = page.headers.get("content-security-policy") ?? "";
        const headerNonce = header.match(/script-src 'nonce-([a-f0-9]{32})'/)?.[1];
        const bodyNonce = (await page.text()).match(/<script nonce="([a-f0-9]{32})"/)?.[1];
        expect(headerNonce).toBeDefined();
        expect(bodyNonce).toBe(headerNonce as string);
        nonces.add(headerNonce as string);
      }
      expect(nonces.size).toBe(3);
    } finally {
      server.stop();
    }
  });

  test("sends no-store and nosniff on 403, 404, and 405 responses", async () => {
    const server = await startOnRandomPort();
    try {
      const responses = [
        await fetch(`${server.url}favicon.ico`),
        await fetch(`${server.url}api/v1/status`, { headers: { host: "attacker.example" } }),
        await fetch(`${server.url}`, { headers: { origin: "http://attacker.example" } }),
        await fetch(`${server.url}api/v1/status`, { method: "DELETE" }),
      ];
      expect(responses.map((response) => response.status)).toEqual([404, 403, 403, 405]);
      for (const response of responses) {
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      }
      expect(responses[3]?.headers.get("allow")).toBe("GET, HEAD");
    } finally {
      server.stop();
    }
  });

  test("serves the newest samples on request and flags truncated metric responses", async () => {
    const start = Date.parse("2026-09-01T00:00:00.000Z");
    const minutes = 7 * 24 * 60 + 80;
    const rows = Array.from({ length: minutes }, (_, index) => ({
      metricKey: "heart_rate",
      observedAt: new Date(start + index * 60_000).toISOString(),
      unit: "bpm",
      value: { state: "observed" as const, value: 60 + (index % 40) },
    }));
    const dense: HealthReadModel & HealthCoverageReadModel = {
      ...query,
      metricSeries: (input) => {
        const inRange = rows.filter(
          (row) => row.observedAt >= input.startAt && row.observedAt < input.endAt,
        );
        const ordered = input.order === "desc" ? inRange.reverse() : inRange;
        return ordered.slice(0, input.limit);
      },
    };
    const server = await startOnRandomPort(undefined, { query: dense });
    const newest = rows.at(-1)?.observedAt;
    const span = `startAt=2026-09-01T00:00:00.000Z&endAt=2026-09-09T00:00:00.000Z`;
    try {
      const oldest = await fetch(`${server.url}api/v1/metrics/heart_rate?${span}&limit=10000`);
      expect(oldest.headers.get("x-zepplens-truncated")).toBe("true");
      const oldestBody = (await oldest.json()) as { observedAt: string }[];
      expect(oldestBody).toHaveLength(10_000);
      expect(oldestBody[0]?.observedAt).toBe(rows[0]?.observedAt as string);

      const latest = await fetch(
        `${server.url}api/v1/metrics/heart_rate?${span}&limit=10000&order=desc`,
      );
      expect(latest.status).toBe(200);
      expect(latest.headers.get("x-zepplens-truncated")).toBe("true");
      const latestBody = (await latest.json()) as { observedAt: string }[];
      expect(latestBody).toHaveLength(10_000);
      expect(latestBody[0]?.observedAt).toBe(newest as string);

      const lastDay = "startAt=2026-09-07T00:00:00.000Z&endAt=2026-09-09T00:00:00.000Z";
      const complete = await fetch(
        `${server.url}api/v1/metrics/heart_rate?${lastDay}&limit=${24 * 60 + 80}&order=desc`,
      );
      expect(complete.headers.get("x-zepplens-truncated")).toBe("false");
      expect((await complete.json()) as unknown[]).toHaveLength(24 * 60 + 80);
      const cut = await fetch(
        `${server.url}api/v1/metrics/heart_rate?${lastDay}&limit=${24 * 60 + 79}&order=desc`,
      );
      expect(cut.headers.get("x-zepplens-truncated")).toBe("true");
      const tail = await fetch(
        `${server.url}api/v1/metrics/heart_rate?startAt=${newest}&endAt=2026-09-09T00:00:00.000Z&limit=1`,
      );
      expect(tail.headers.get("x-zepplens-truncated")).toBe("false");
    } finally {
      server.stop();
    }
  });

  test("enforces optional bearer-token authentication on API routes while keeping SPA HTML accessible", async () => {
    const apiToken = "test-only-bearer-token-0123456789";
    const sameLengthWrong = "test-only-bearer-token-9876543210";
    expect(sameLengthWrong.length).toBe(apiToken.length);

    expect(() =>
      startDashboardServer({
        apiToken: "test-only-short-token",
        html: "<!doctype html><main>dashboard</main>",
        port: 49_152,
        query,
      }),
    ).toThrow("Dashboard API token is too short");

    const server = await startOnRandomPort("<!doctype html><main>dashboard</main>", {
      apiToken,
    });
    try {
      const missing = await fetch(`${server.url}api/v1/status`);
      expect(missing.status).toBe(401);
      expect(missing.headers.get("www-authenticate")).toBe("Bearer");
      expect(missing.headers.get("cache-control")).toBe("no-store");
      expect(missing.headers.get("x-content-type-options")).toBe("nosniff");

      for (const authorization of [
        `Bearer ${sameLengthWrong}`,
        "Bearer test-only-shorter",
        `Bearer ${apiToken}-extra`,
        apiToken,
        `Basic ${apiToken}`,
      ]) {
        const rejected = await fetch(`${server.url}api/v1/status`, {
          headers: { authorization },
        });
        expect(rejected.status).toBe(401);
        expect(rejected.headers.get("www-authenticate")).toBe("Bearer");
        expect(rejected.headers.get("cache-control")).toBe("no-store");
        expect(rejected.headers.get("x-content-type-options")).toBe("nosniff");
      }

      const authorized = await fetch(`${server.url}api/v1/status`, {
        headers: { authorization: `Bearer ${apiToken}` },
      });
      expect(authorized.status).toBe(200);
      expect(await authorized.json()).toEqual({
        counts: { coverage: 1, metrics: 2, rawRecords: 3 },
        lastSync: null,
        network: { exposure: "loopback" },
      });

      const page = await fetch(server.url);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("<main>dashboard</main>");

      const badHost = await fetch(`${server.url}api/v1/status`, {
        headers: { authorization: `Bearer ${apiToken}`, host: "attacker.example" },
      });
      expect(badHost.status).toBe(403);
      const badOrigin = await fetch(`${server.url}api/v1/status`, {
        headers: { authorization: `Bearer ${apiToken}`, origin: "https://attacker.example" },
      });
      expect(badOrigin.status).toBe(403);
    } finally {
      server.stop();
    }
  });
});

test("reports truncation when the limit cuts between rows sharing one instant", async () => {
  const observedAt = "2026-09-01T00:00:00.000Z";
  const rows = ["bpm", "count"].map((unit) => ({
    metricKey: "heart_rate",
    observedAt,
    unit,
    value: { state: "observed" as const, value: 1 },
  }));
  const server = await startOnRandomPort(undefined, {
    query: {
      ...query,
      metricSeries: (input) =>
        (input.order === "desc" ? [...rows].reverse() : rows)
          .filter((row) => row.observedAt >= input.startAt && row.observedAt < input.endAt)
          .slice(0, input.limit),
    },
  });
  try {
    for (const order of ["asc", "desc"]) {
      const metrics = `${server.url}api/v1/metrics/heart_rate?${week}&order=${order}`;
      const cut = await fetch(`${metrics}&limit=1`);
      expect(cut.headers.get("x-zepplens-truncated")).toBe("true");
      const whole = await fetch(`${metrics}&limit=2`);
      expect(whole.headers.get("x-zepplens-truncated")).toBe("false");
    }
  } finally {
    server.stop();
  }
});

const week = "startAt=2026-09-01T00:00:00.000Z&endAt=2026-09-08T00:00:00.000Z";

function expectJsonHeaders(response: Response) {
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("x-zepplens-api-version")).toBe("1");
  expect(response.headers.get("content-type")).toContain("application/json");
}

async function startOnRandomPort(
  html = "<!doctype html><main>dashboard</main>",
  options: {
    allowedHosts?: readonly string[];
    apiToken?: string;
    hostname?: "0.0.0.0" | "127.0.0.1";
    query?: HealthReadModel & HealthCoverageReadModel;
    sync?: NonNullable<Parameters<typeof startDashboardServer>[0]["sync"]>;
  } = {},
) {
  let lastError: unknown;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      return startDashboardServer({
        query,
        ...options,
        html,
        port: 49_152 + ((crypto.getRandomValues(new Uint16Array(1))[0] ?? 0) % 16_383),
      });
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

describe("local dashboard commands", () => {
  test("requires explicit same-origin JSON and bearer access before starting, cancelling or calling Ollama", async () => {
    const requests: (string | undefined)[] = [];
    const apiToken = "test-only-credential".repeat(2);
    const server = await startOnRandomPort(undefined, {
      apiToken,
      sync: async (signal, progress, from) => {
        requests.push(from);
        progress(3);
        if (!from) return;
        await new Promise<void>((_, reject) =>
          signal.addEventListener("abort", () => reject(new Error("private message"))),
        );
      },
    });
    const origin = server.url.origin;
    const headers = {
      origin,
      "content-type": "application/json",
      authorization: `Bearer ${apiToken}`,
    };
    const endpoint = new URL("/api/v1/sync", origin);
    const post = (body: unknown, overrides: Record<string, string> = {}, url = endpoint) =>
      fetch(url, {
        method: "POST",
        headers: { ...headers, ...overrides },
        body: JSON.stringify(body),
      });
    const read = async () => await (await fetch(endpoint, { headers })).json();
    try {
      for (const path of ["sync", "ollama"]) {
        const url = new URL(`/api/v1/${path}`, origin);
        for (const invalid of ["", "null", "https://example.invalid"])
          expect((await post({ action: "start" }, { origin: invalid }, url)).status).toBe(403);
        expect((await post({ action: "start" }, { authorization: "" }, url)).status).toBe(401);
        expect(
          (await post({ action: "start" }, { "content-type": "text/plain" }, url)).status,
        ).toBe(400);
      }
      expect((await fetch(endpoint)).status).toBe(401);
      for (const invalid of [
        null,
        {},
        [],
        { action: "start", history: "203x-12-01" },
        { action: "start", history: "2099-12-01" },
        { action: "start", command: "shell" },
        { action: "cancel" },
      ])
        expect((await post(invalid)).status).toBe(400);
      expect(requests).toEqual([]);
      const active = await post({ action: "start", history: "2024-02-29" });
      expect(active.status).toBe(202);
      expect(await active.json()).toEqual({
        id: 1,
        from: "2024-02-29",
        phase: "running",
        batches: 3,
      });
      expect((await post({ action: "start" })).status).toBe(409);
      expect((await post({ action: "cancel", id: 2 })).status).toBe(409);
      expect((await post({ action: "cancel", id: 1 })).status).toBe(202);
      expect(await read()).toMatchObject({ phase: "cancelled" });
      expect((await post({ action: "start" })).status).toBe(202);
      expect(await read()).toEqual({ id: 2, phase: "synced", batches: 3 });
      expect(requests).toEqual(["2024-02-29", undefined]);
    } finally {
      await server.stop();
    }
  });
  test("LAN stays read-only even for same-origin requests over loopback", async () => {
    let calls = 0;
    const server = await startOnRandomPort(undefined, {
      hostname: "0.0.0.0",
      allowedHosts: ["127.0.0.1"],
      sync: async () => {
        calls++;
      },
    });
    try {
      for (const path of ["sync", "ollama"]) {
        const response = await fetch(new URL(`/api/v1/${path}`, server.url), {
          method: "POST",
          headers: { origin: server.url.origin, "content-type": "application/json" },
          body: '{"action":"start"}',
        });
        expect(response.status).toBe(405);
      }
      expect(calls).toBe(0);
    } finally {
      await server.stop();
    }
  });
  test("shutdown waits until the active writer has released its resources", async () => {
    let drained = false;
    const server = await startOnRandomPort(undefined, {
      sync: async (signal) => {
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
        await Bun.sleep(8);
        drained = true;
      },
    });
    try {
      const response = await fetch(new URL("/api/v1/sync", server.url), {
        method: "POST",
        headers: { origin: server.url.origin, "content-type": "application/json" },
        body: '{"action":"start"}',
      });
      expect(response.status).toBe(202);
    } finally {
      await server.stop();
    }
    expect(drained).toBe(true);
  });
});
