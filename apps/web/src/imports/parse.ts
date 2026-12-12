import { readWorkouts } from "@zepplens/contracts/sport-csv";
import { ImportError, type ImportedWorkout, maxWorkouts, type Summary } from "./model";
import { readWorkoutXml } from "./workout-xml";
import { maxCsvBytes, readSportZip } from "./zepp-zip";

async function normalize(row: Summary): Promise<ImportedWorkout> {
  const startedAt = new Date(row.instant).toISOString();
  const endedAt = new Date(row.end ?? row.instant + row.durationSeconds * 1000).toISOString();
  const signature = JSON.stringify([row.sport, startedAt, row.durationSeconds, row.distanceMeters]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(signature));
  const id = Array.from(new Uint8Array(digest), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
  return {
    id,
    source: row.source,
    sport: row.sport,
    startedAt,
    endedAt,
    durationSeconds: row.durationSeconds,
    distanceMeters: row.distanceMeters,
    caloriesKcal: row.caloriesKcal,
    averageHeartRate: null,
    maximumHeartRate: null,
    ascentMeters: null,
    descentMeters: null,
    detailState: "unsupported",
    detailHeartRate: null,
  };
}

async function summaries(file: File): Promise<Summary[]> {
  if (!file.size) throw new ImportError("This file is empty.");
  if (/\.(zip|csv)$/i.test(file.name)) {
    const zip = /\.zip$/i.test(file.name);
    if (!zip && file.size > maxCsvBytes) throw new ImportError("Choose a SPORT.csv up to 8 MiB.");
    const text = zip ? await readSportZip(file) : await file.text();
    try {
      return readWorkouts(text).map((row) => ({
        source: "Zepp export",
        instant: row.instant,
        sport: row.sport,
        durationSeconds: row.seconds,
        distanceMeters: row.meters,
        caloriesKcal: row.calories,
      }));
    } catch {
      throw new ImportError(
        "Use a Zepp SPORT.csv with type, startTime (including time zone), sportTime(s) and distance(m).",
      );
    }
  }
  if (/\.(tcx|gpx|xml)$/i.test(file.name)) return readWorkoutXml(file);
  throw new ImportError("Choose a Zepp ZIP, SPORT.csv, TCX, GPX or Apple Health export.xml.");
}

export async function previewFiles(files: File[]) {
  if (!files.length || files.length > 100) throw new ImportError("Choose 1 to 100 files.");
  const unique = new Map<string, ImportedWorkout>();
  let total = 0;
  for (const file of files) {
    const rows = await summaries(file);
    if (!rows.length)
      throw new ImportError("One of the selected files contains no supported workouts.");
    total += rows.length;
    if (total > maxWorkouts) throw new ImportError("Select up to 50,000 workouts per import.");
    for (let i = 0; i < rows.length; i += 256) {
      for (const record of await Promise.all(rows.slice(i, i + 256).map(normalize))) {
        if (!unique.has(record.id)) unique.set(record.id, record);
      }
    }
  }
  return {
    total,
    workouts: [...unique.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
  };
}
