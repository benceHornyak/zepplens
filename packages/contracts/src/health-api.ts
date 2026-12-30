import { z } from "zod";
import { dailyMetricKeys } from "./health-metrics";
import { canonicalTimestampSchema, maxQueryRangeMilliseconds, metricKeySchema } from "./primitives";

export { maxQueryRangeMilliseconds } from "./primitives";

export const healthApiVersion = "1" as const;

export const missingReasons = ["not_fetched", "not_provided", "source_gap", "unsupported"] as const;

export const missingReasonSchema = z.enum(missingReasons);
export type MissingReasonContract = z.infer<typeof missingReasonSchema>;

export const missingValueSchema = z
  .object({
    reason: missingReasonSchema,
    state: z.literal("missing"),
  })
  .strict();

export const observedValueSchema = z
  .object({
    state: z.literal("observed"),
    value: z.union([z.number().finite(), z.string()]),
  })
  .strict();

export const metricObservationSchema = z
  .object({
    metricKey: metricKeySchema,
    observedAt: canonicalTimestampSchema,
    unit: z.string().min(1),
    value: z.union([missingValueSchema, observedValueSchema]),
  })
  .strict();

export const metricObservationsSchema = z.array(metricObservationSchema).max(10_000);
export type MetricObservationContract = z.infer<typeof metricObservationSchema>;

/** `asc` returns the oldest `limit` rows (default); `desc` returns the newest `limit`, newest first. */
export const metricSeriesOrders = ["asc", "desc"] as const;
export const metricSeriesOrderSchema = z.enum(metricSeriesOrders);
export type MetricSeriesOrderContract = z.infer<typeof metricSeriesOrderSchema>;

export const metricSeriesQuerySchema = z
  .object({
    endAt: canonicalTimestampSchema,
    limit: z.number().int().min(1).max(10_000),
    metricKey: metricKeySchema,
    order: metricSeriesOrderSchema.exactOptional(),
    startAt: canonicalTimestampSchema,
  })
  .strict()
  .refine(
    (query) =>
      Date.parse(query.endAt) > Date.parse(query.startAt) &&
      Date.parse(query.endAt) - Date.parse(query.startAt) <= maxQueryRangeMilliseconds,
    "Metric query range must be positive and at most 366 days",
  );
export type MetricSeriesQueryContract = z.infer<typeof metricSeriesQuerySchema>;

/** Every metric key a ZeppLens source writes; anything else is unknown rather than empty. */
export const healthMetricKeys = [
  ...dailyMetricKeys,
  "heart_rate",
  "resting_heart_rate",
  "hrv_ms",
  "readiness_score",
  "training_load",
  "vo2_max",
  "body_weight_kg",
  "recovery_time_hours",
  "body_charge",
] as const;

/** `loopback` binds 127.0.0.1 only; `lan` listens on every interface (`serve --host 0.0.0.0`). */
export const networkExposureSchema = z
  .object({
    exposure: z.enum(["lan", "loopback"]),
  })
  .strict();
export type NetworkExposureContract = z.infer<typeof networkExposureSchema>;

export const lastSyncSchema = z
  .object({
    completedAt: canonicalTimestampSchema.nullable(),
    startedAt: canonicalTimestampSchema,
    status: z.string(),
  })
  .strict();

export const archiveHealthStatusSchema = z
  .object({
    counts: z
      .object({
        coverage: z.number().int().nonnegative(),
        metrics: z.number().int().nonnegative(),
        rawRecords: z.number().int().nonnegative(),
      })
      .strict(),
    lastSync: lastSyncSchema.nullable(),
  })
  .strict();
export type ArchiveHealthStatusContract = z.infer<typeof archiveHealthStatusSchema>;

export const healthStatusSchema = archiveHealthStatusSchema
  .extend({
    /** Added by the dashboard server; absent from the archive-only status (e.g. MCP). */
    network: networkExposureSchema.exactOptional(),
    workoutBounds: z
      .strictObject({
        startAt: canonicalTimestampSchema,
        endAt: canonicalTimestampSchema,
      })
      .exactOptional(),
  })
  .strict();
export type HealthStatusContract = z.infer<typeof healthStatusSchema>;

export class ContractValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContractValidationError";
  }
}

export class UnknownMetricError extends ContractValidationError {
  constructor() {
    super("Metric key is not a known ZeppLens metric");
    this.name = "UnknownMetricError";
  }
}

export function parseMetricSeriesQuery(
  metricKey: string,
  search: URLSearchParams,
): MetricSeriesQueryContract {
  if (!metricKeySchema.safeParse(metricKey).success) {
    throw new ContractValidationError("Metric key is invalid");
  }
  if (!(healthMetricKeys as readonly string[]).includes(metricKey)) throw new UnknownMetricError();
  const params = parseStrictSearchParams(search, ["endAt", "limit", "order", "startAt"]);
  if (!params.startAt || !params.endAt) {
    throw new ContractValidationError("startAt and endAt are required");
  }
  return validateMetricSeriesQuery({
    endAt: params.endAt,
    limit: parseDecimalInteger(params.limit ?? "1000"),
    metricKey,
    order: (params.order ?? "asc") as MetricSeriesOrderContract,
    startAt: params.startAt,
  });
}

export function validateMetricSeriesQuery(
  input: MetricSeriesQueryContract,
): MetricSeriesQueryContract {
  const parsed = metricSeriesQuerySchema.safeParse(input);
  if (!parsed.success) {
    throw new ContractValidationError(parsed.error.issues[0]?.message ?? "Metric query is invalid");
  }
  return parsed.data;
}

/** Reads each allowed parameter at most once; unknown or repeated parameters are rejected. */
export function parseStrictSearchParams<Key extends string>(
  search: URLSearchParams,
  allowed: readonly Key[],
): Partial<Record<Key, string>> {
  const params = new Map<string, string>();
  for (const [key, value] of search) {
    if (!(allowed as readonly string[]).includes(key) || params.has(key)) {
      throw new ContractValidationError("Query parameters are invalid");
    }
    params.set(key, value);
  }
  return Object.fromEntries(params) as Partial<Record<Key, string>>;
}

/** Plain decimal digits only: no sign, exponent, hex, whitespace, or fraction. */
export function parseDecimalInteger(value: string): number {
  if (!/^\d{1,15}$/.test(value)) throw new ContractValidationError("Integer parameter is invalid");
  return Number(value);
}

export function parseHealthStatus(value: unknown): HealthStatusContract {
  const parsed = healthStatusSchema.safeParse(value);
  if (!parsed.success) throw new ContractValidationError("Status response is invalid");
  return parsed.data;
}

export function parseMetricObservations(value: unknown): MetricObservationContract[] {
  const parsed = metricObservationsSchema.safeParse(value);
  if (!parsed.success) throw new ContractValidationError("Metric response is invalid");
  return parsed.data;
}
