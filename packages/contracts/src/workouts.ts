import { z } from "zod";
import {
  ContractValidationError,
  parseDecimalInteger,
  parseStrictSearchParams,
} from "./health-api";
import { canonicalTimestampSchema, maxQueryRangeMilliseconds } from "./primitives";

const measurement = z.number().finite().nonnegative().nullable();
export const workoutIdSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const workoutSchema = z
  .object({
    id: workoutIdSchema,
    startedAt: canonicalTimestampSchema,
    endedAt: canonicalTimestampSchema,
    sport: z.string().min(1).max(32),
    durationSeconds: z.number().finite().nonnegative(),
    distanceMeters: measurement,
    caloriesKcal: measurement,
    averageHeartRate: measurement,
    maximumHeartRate: measurement,
    ascentMeters: measurement,
    descentMeters: measurement,
    detailState: z.enum(["fetched", "unsupported"]),
    detailHeartRate: z
      .object({
        encodedPoints: z.number().int().positive(),
        minimumBpm: z.number().min(20).max(240),
        maximumBpm: z.number().min(20).max(240),
      })
      .strict()
      .nullable(),
  })
  .strict();
export const workoutQuerySchema = z
  .object({
    startAt: canonicalTimestampSchema,
    endAt: canonicalTimestampSchema,
    limit: z.number().int().min(1).max(100),
    offset: z.number().int().min(0).max(100000).optional(),
  })
  .strict()
  .refine(
    (q) =>
      Date.parse(q.endAt) > Date.parse(q.startAt) &&
      Date.parse(q.endAt) - Date.parse(q.startAt) <= maxQueryRangeMilliseconds,
    "Range must be positive and at most 366 days",
  );
/**
 * `fetchedUntil` is the end of the gap-free run of successful workout fetches that starts at the
 * query's startAt, capped at endAt; null when no fetch covers startAt. Only [startAt,
 * fetchedUntil) is known; later time may still hold workouts that were never synced.
 * `state`: fetched_present when items exist; otherwise fetched_empty when fetchedUntil reaches
 * endAt, partially_fetched when it stops earlier (no workouts before it, the rest unknown), and
 * not_fetched when it is null.
 */
export const workoutPageSchema = z
  .object({
    fetchedUntil: canonicalTimestampSchema.nullable(),
    items: z.array(workoutSchema),
    nextOffset: z.number().int().nonnegative().nullable(),
    state: z.enum(["not_fetched", "partially_fetched", "fetched_empty", "fetched_present"]),
  })
  .strict()
  .refine(
    (page) =>
      (page.state === "fetched_present") === page.items.length > 0 &&
      (page.state === "not_fetched") === (page.fetchedUntil === null && !page.items.length),
    "Workout page state contradicts its items or fetchedUntil",
  );
export type Workout = z.infer<typeof workoutSchema>;
export type WorkoutQuery = z.infer<typeof workoutQuerySchema>;
export type WorkoutPage = z.infer<typeof workoutPageSchema>;

/** Strict URL parsing shared with metric queries: decimal integers only, no repeats or extras. */
export function parseWorkoutQuery(search: URLSearchParams): WorkoutQuery {
  const params = parseStrictSearchParams(search, ["endAt", "limit", "offset", "startAt"]);
  const parsed = workoutQuerySchema.safeParse({
    endAt: params.endAt,
    limit: parseDecimalInteger(params.limit ?? "50"),
    ...(params.offset === undefined ? {} : { offset: parseDecimalInteger(params.offset) }),
    startAt: params.startAt,
  });
  if (!parsed.success) throw new ContractValidationError("Workout query is invalid");
  return parsed.data;
}
