export interface DayRange {
  endAt: string;
  startAt: string;
}

export type RangeDays = 7 | 30 | 90 | 365;

export const dayMs = 24 * 60 * 60 * 1000;

/**
 * The last `days` local calendar days up to `now`: the start is the same local clock time `days`
 * dates back, so the window always reaches the local midnight `days - 1` dates back even when a
 * DST change makes it 167 or 169 hours long.
 */
export function recentRange(days: number, now = new Date()): DayRange {
  const start = new Date(now);
  start.setDate(start.getDate() - days);
  return { endAt: now.toISOString(), startAt: start.toISOString() };
}

export function localDate(at: Date): string {
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
}

export function rangeHeading(days: number): string {
  if (days === 7) return "Last seven days";
  return `Last ${days} days`;
}
