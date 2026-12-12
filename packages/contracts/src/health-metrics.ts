export const dailyMetricKeys = [
  "steps",
  "distance_meters",
  "active_calories_kcal",
  "sleep_total_minutes",
  "sleep_deep_minutes",
  "sleep_light_minutes",
  "sleep_awake_minutes",
] as const;

export type DailyMetricKey = (typeof dailyMetricKeys)[number];

export const sleepMetricKeys = [
  "sleep_total_minutes",
  "sleep_deep_minutes",
  "sleep_light_minutes",
  "sleep_awake_minutes",
] as const satisfies readonly DailyMetricKey[];
