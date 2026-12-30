import { coverageMetricKeys, type Workout } from "@zepplens/contracts";

declare const ZEPPLENS_DEMO: boolean;
export const isDemo = typeof ZEPPLENS_DEMO !== "undefined" && ZEPPLENS_DEMO;

const day = 86400000;
function sample(metric: string, t: number): [number, string] {
  const i = Math.floor(t / day);
  const wave = Math.sin(i * 1.83) + 0.4 * Math.cos(i * 0.2);
  const steps = Math.round(8700 + 3700 * wave);
  const deep = Math.round(93 + 21 * wave);
  const light = Math.round(343 + 45 * Math.cos(i * 2.7));
  const values: Record<string, [number, string]> = {
    steps: [steps, "steps"],
    distance_meters: [Math.round(steps * 0.78), "m"],
    active_calories_kcal: [Math.round(steps * 0.045), "kcal"],
    sleep_total_minutes: [deep + light, "min"],
    sleep_deep_minutes: [deep, "min"],
    sleep_light_minutes: [light, "min"],
    sleep_awake_minutes: [Math.round(22 + 10 * wave), "min"],
    resting_heart_rate: [Math.round(56 + 4 * wave), "bpm"],
    hrv_ms: [Math.round(69 - 12 * wave), "ms"],
    readiness_score: [Math.round(79 - 8 * wave), "score"],
    training_load: [Math.round(153 + 50 * wave), "score"],
    vo2_max: [Math.round(45 + wave), "ml/kg/min"],
    body_weight_kg: [Math.round(688 + wave * 5) / 10, "kg"],
    recovery_time_hours: [Math.round(16 + 6 * wave), "h"],
  };
  if (metric === "heart_rate")
    return [Math.round(78 + 19 * Math.sin(t / 180000) + 8 * Math.cos(t / 92000)), "bpm"];
  if (metric === "body_charge")
    return [Math.round(62 + 22 * Math.sin(t / 14400000) + 8 * Math.cos(t / 3600000)), "score"];
  return values[metric] ?? [0, ""];
}
function sampleWorkout(t: number): Workout {
  const i = Math.floor(t / day);
  const sport = i % 5 === 0 ? "9" : i % 7 === 0 ? "16" : "1";
  const meters =
    sport === "16"
      ? null
      : sport === "9"
        ? 18000 + (i % 18000)
        : ([5000, 7100, 10000, 6200, 12500, 8400][i % 6] ?? 5000);
  const durationSeconds = meters
    ? Math.round(meters * (sport === "9" ? 0.16 : 0.31 + (i % 17) / 500))
    : 1800;
  return {
    id: t.toString(16).padStart(64, "0"),
    sport,
    startedAt: new Date(t).toISOString(),
    endedAt: new Date(t + durationSeconds * 1000).toISOString(),
    durationSeconds,
    distanceMeters: meters,
    averageHeartRate: 132 + (i % 20),
    maximumHeartRate: 164 + (i % 15),
    caloriesKcal: Math.round(durationSeconds * 0.14),
    ascentMeters: meters ? i % 114 : null,
    descentMeters: meters ? i % 112 : null,
    detailState: "unsupported",
    detailHeartRate: null,
  };
}

// The static demo uses the real dashboard contracts with a deterministic, browser-only archive.
export function createDemoFetch(now: number) {
  const start = new Date(new Date(now).getFullYear() - 2, 0, 1).getTime();
  const completedAt = new Date(now).toISOString();
  return async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "https://demo.invalid");
    const path = url.pathname;
    const param = (name: string) => url.searchParams.get(name) ?? "";
    if (path === "/api/v1/status")
      return Response.json({
        workoutBounds: { startAt: new Date(start).toISOString(), endAt: completedAt },
        counts: {
          coverage: coverageMetricKeys.length,
          metrics: Math.floor((now - start) / 60000),
          rawRecords: 0,
        },
        lastSync: { startedAt: completedAt, completedAt, status: "succeeded" },
      });
    const from = Date.parse(param("startAt")),
      until = Date.parse(param("endAt"));
    const a = Math.max(start, from),
      b = Math.min(now, until),
      limit = Number(param("limit"));
    if (path === "/api/v1/coverage") {
      const intervals =
        a < b
          ? coverageMetricKeys
              .filter((k) => !param("metricKey") || param("metricKey") === k)
              .map((metricKey) => ({
                metricKey,
                sourceScope: "demo",
                startAt: new Date(a).toISOString(),
                endAt: new Date(b).toISOString(),
                state: "fetched_present",
              }))
          : [];
      return Response.json({
        intervals: intervals.slice(0, limit),
        truncated: intervals.length > limit,
      });
    }
    if (path === "/api/v1/workouts") {
      const items: Workout[] = [];
      for (const d = new Date(b - 1); d.getTime() >= a - day; d.setDate(d.getDate() - 1)) {
        d.setHours(8, 15, 0, 0);
        const t = d.getTime();
        if (t >= a && t < b && t + 7200000 < now && (Math.floor(t / day) * 13) % 23 < 10)
          items.push(sampleWorkout(t));
      }
      const offset = Number(param("offset"));
      const fetchedUntil = from >= start && a < b ? new Date(b).toISOString() : null;
      return Response.json({
        items: items.slice(offset, offset + limit),
        nextOffset: items.length > offset + limit ? offset + limit : null,
        fetchedUntil,
        state:
          items.length > offset
            ? "fetched_present"
            : !fetchedUntil
              ? "not_fetched"
              : until === b
                ? "fetched_empty"
                : "partially_fetched",
      });
    }
    if (!path.startsWith("/api/v1/metrics/")) return new Response(null, { status: 404 });
    const metricKey = path.slice("/api/v1/metrics/".length);
    const stride = metricKey === "heart_rate" || metricKey === "body_charge" ? 60000 : day;
    const rows = [];
    for (
      let t = Math.floor((b - 1) / stride) * stride;
      t >= a && rows.length <= limit;
      t -= stride
    ) {
      const [value, unit] = sample(metricKey, t);
      if (unit)
        rows.push({
          metricKey,
          observedAt: new Date(t).toISOString(),
          unit,
          value: { state: "observed", value },
        });
    }
    return Response.json(rows.slice(0, limit), {
      headers: { "x-zepplens-truncated": String(rows.length > limit) },
    });
  };
}
