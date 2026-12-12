import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { MetricObservation } from "@zepplens/application";
import { withAtomicOwnerOnlyFile } from "../owner-only-file";
import type { SqliteHealthQuery } from "./sqlite-health-query";

export type HealthExportFormat = "json" | "csv";

export interface HealthExportOptions {
  includeWorkouts?: boolean;
}

export interface HealthExportResult {
  records: number;
  workouts?: number;
}

export async function exportHealthMetrics(
  query: SqliteHealthQuery,
  path: string,
  format: HealthExportFormat,
  range: { endAt: string; startAt: string },
  options?: HealthExportOptions,
): Promise<HealthExportResult> {
  const includeWorkouts = options?.includeWorkouts === true;
  if (includeWorkouts && format === "csv") {
    throw new Error("Workouts export requires JSON format");
  }
  await mkdir(dirname(path), { mode: 0o700, recursive: true });
  return withAtomicOwnerOnlyFile(path, async (handle) => {
    let records = 0;
    if (format === "json") {
      await handle.write(`{"exportVersion":1,"range":${JSON.stringify(range)},"metrics":[`);
      for (const metric of query.exportMetrics(range)) {
        await handle.write(`${records === 0 ? "" : ","}${JSON.stringify(metric)}`);
        records += 1;
      }
      if (includeWorkouts) {
        let workouts = 0;
        await handle.write('],"workouts":[');
        for (const workout of query.exportWorkouts(range)) {
          await handle.write(`${workouts === 0 ? "" : ","}${JSON.stringify(workout)}`);
          workouts += 1;
        }
        await handle.write("]}\n");
        return { records, workouts };
      }
      await handle.write("]}\n");
      return { records };
    }

    await handle.write("metric_key,observed_at,state,missing_reason,value,unit\n");
    for (const metric of query.exportMetrics(range)) {
      await handle.write(`${toCsvRow(metric)}\n`);
      records += 1;
    }
    return { records };
  });
}

function toCsvRow(metric: MetricObservation): string {
  const missingReason = metric.value.state === "missing" ? metric.value.reason : "";
  const value = metric.value.state === "observed" ? String(metric.value.value) : "";
  return [
    metric.metricKey,
    metric.observedAt,
    metric.value.state,
    missingReason,
    value,
    metric.unit,
  ]
    .map(csvField)
    .join(",");
}

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}
