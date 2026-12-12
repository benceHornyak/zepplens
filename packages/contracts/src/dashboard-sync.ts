import { z } from "zod";
import { calendarDateSchema } from "./primitives";

export const syncRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("start"),
    history: z.union([z.enum(["month", "year", "all"]), calendarDateSchema]).optional(),
  }),
  z.strictObject({ action: z.literal("cancel"), id: z.number().int().positive() }),
]);
export type DashboardSyncRequest = z.infer<typeof syncRequestSchema>;

export const syncFailureSchema = z.enum([
  "auth",
  "encrypted",
  "locked",
  "account",
  "rate_limit",
  "zepp",
  "network",
  "unknown",
]);
export type SyncFailure = z.infer<typeof syncFailureSchema>;

export const syncProgressSchema = z.strictObject({
  phase: z.enum(["ready", "running", "failed", "synced", "cancelled"]),
  batches: z.number().int().nonnegative(),
  id: z.number().int().nonnegative(),
  from: calendarDateSchema.optional(),
  reason: syncFailureSchema.optional(),
});
export type DashboardSyncProgress = z.infer<typeof syncProgressSchema>;
