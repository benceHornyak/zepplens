import { z } from "zod";

export const maxQueryRangeMilliseconds = 366 * 24 * 60 * 60 * 1_000;
export const metricKeyPattern = /^[a-z][a-z0-9_]{0,63}$/;

function isCanonicalTimestamp(value: string): boolean {
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export const canonicalTimestampSchema = z
  .string()
  .refine(isCanonicalTimestamp, "Use a canonical ISO 8601 UTC timestamp");

export const calendarDateSchema = z.string().refine(isCalendarDate, "Use a valid YYYY-MM-DD date");

export const metricKeySchema = z.string().regex(metricKeyPattern);
