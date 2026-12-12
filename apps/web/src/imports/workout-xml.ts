import { parser, type Tag } from "sax";
import { ImportError, maxWorkouts, type Summary } from "./model";

function instant(value?: string) {
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d\d:\d\d:\d\d)(\.\d+)?\s?(Z|[+-]\d\d:?\d\d)$/.exec(
    value ?? "",
  );
  if (!match) throw new ImportError("Workouts need timestamps with time zones.");
  const stamp = `${match[1]}T${match[2]}`;
  const result = Date.parse(`${stamp}${match[3] ?? ""}${match[4]}`);
  if (!Number.isFinite(result) || new Date(`${stamp}Z`).toISOString().slice(0, 19) !== stamp)
    throw new ImportError("Invalid workout date.");
  return result;
}

function measurement(value?: string) {
  const number = Number(value);
  if (
    !value ||
    !/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value) ||
    !Number.isFinite(number) ||
    number >= 1e10
  )
    throw new ImportError("Invalid workout measurement.");
  return number;
}

function sportCode(value = "") {
  switch (value.replace(/^HKWorkoutActivityType/, "").toLowerCase()) {
    case "run":
    case "running":
      return "1";
    case "bike":
    case "cycling":
    case "biking":
    case "ride":
      return "9";
    case "walk":
    case "walking":
      return "Walking";
    case "hike":
    case "hiking":
      return "Hiking";
    case "swim":
    case "swimming":
      return "Swimming";
    case "rowing":
      return "Rowing";
    case "yoga":
      return "Yoga";
    case "traditionalstrengthtraining":
    case "functionalstrengthtraining":
      return "Strength";
    default:
      return "Other";
  }
}

function quantity(
  value: string | undefined,
  unit: string | undefined,
  factors: Record<string, number>,
) {
  if (!value || !unit || !Object.hasOwn(factors, unit)) return null;
  return measurement(value) * (factors[unit] ?? 0);
}
const meters = { m: 1, km: 1000, mi: 1609.344, yd: 0.9144, ft: 0.3048 };
const energy = { kcal: 1, Cal: 1, kJ: 1 / 4.184 };

function appleWorkout(attrs: Tag["attributes"]): Summary {
  const start = instant(attrs.startDate);
  const end = instant(attrs.endDate);
  if (end < start) throw new ImportError("A workout ended before it started.");
  return {
    source: "Apple Health",
    sport: sportCode(attrs.workoutActivityType),
    instant: start,
    end,
    durationSeconds:
      quantity(attrs.duration, attrs.durationUnit, { s: 1, min: 60, h: 3600 }) ??
      (end - start) / 1000,
    distanceMeters: quantity(attrs.totalDistance, attrs.totalDistanceUnit, meters),
    caloriesKcal: quantity(attrs.totalEnergyBurned, attrs.totalEnergyBurnedUnit, energy),
  };
}

type Point = { lat: number; lon: number };
function trackPoint(attrs: Tag["attributes"]) {
  const lat = Number(attrs.lat);
  const lon = Number(attrs.lon);
  if (!attrs.lat?.trim() || !attrs.lon?.trim() || !(Math.abs(lat) <= 90 && Math.abs(lon) <= 180))
    throw new ImportError("Invalid GPX coordinates.");
  return { lat, lon };
}

// Great-circle distance between consecutive points in the same track segment.
function distance(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((a.lat - b.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((a.lon - b.lon) * rad) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

export async function readWorkoutXml(file: Blob): Promise<Summary[]> {
  if (file.size > 1024 * 1024 * 1024) throw new ImportError("Choose XML files up to 1 GiB each.");
  const xml = parser(true, { trim: true, noscript: true, position: false });
  const tags: string[] = [];
  const rows: Summary[] = [];
  let text = "";
  let current: Summary | undefined;
  let previous: Point | undefined;
  let lapSeconds: number | undefined;
  let lapDistance: number | null = null;
  let lapEnergy: number | null = null;
  let trackTimes = 0;
  let timedMeters = 0;
  const finish = () => {
    if (!current || !Number.isFinite(current.instant))
      throw new ImportError("Missing workout start time.");
    if (rows.length >= maxWorkouts) throw new ImportError("Too many workouts in this file.");
    rows.push(current);
    current = undefined;
  };
  xml.ondoctype = (declaration) => {
    if (/<!ENTITY|\b(?:SYSTEM|PUBLIC)\b/i.test(declaration))
      throw new ImportError("External XML definitions are unsupported.");
  };
  xml.onopentag = (tag) => {
    if (tags.length >= 64) throw new ImportError("XML nesting is too deep.");
    const name = tag.name.split(":").pop() ?? "";
    tags.push(name);
    text = "";
    const attrs = (tag as Tag).attributes;
    const root = tags[0];
    const parent = tags.at(-2);
    if (root === "HealthData") {
      if (name === "Workout" && parent === "HealthData") current = appleWorkout(attrs);
      if (name === "WorkoutStatistics" && parent === "Workout" && current) {
        if (attrs.type?.startsWith("HKQuantityTypeIdentifierDistance"))
          current.distanceMeters ??= quantity(attrs.sum, attrs.unit, meters);
        if (attrs.type === "HKQuantityTypeIdentifierActiveEnergyBurned")
          current.caloriesKcal ??= quantity(attrs.sum, attrs.unit, energy);
      }
    } else if (root === "TrainingCenterDatabase") {
      if (name === "Activity" && parent === "Activities")
        current = {
          source: "TCX",
          sport: sportCode(attrs.Sport),
          instant: NaN,
          durationSeconds: 0,
          distanceMeters: 0,
          caloriesKcal: 0,
        };
      if (name === "Lap" && parent === "Activity" && current) {
        if (!Number.isFinite(current.instant)) current.instant = instant(attrs.StartTime);
        lapSeconds = undefined;
        lapDistance = null;
        lapEnergy = null;
      }
    } else if (root === "gpx") {
      if (name === "trk" && parent === "gpx") {
        current = {
          source: "GPX",
          sport: "Other",
          instant: NaN,
          durationSeconds: 0,
          distanceMeters: 0,
          caloriesKcal: null,
        };
        trackTimes = 0;
        timedMeters = 0;
      }
      if (name === "trkseg") previous = undefined;
      if (name === "trkpt" && parent === "trkseg" && current) {
        const point = trackPoint(attrs);
        // Count geometry only from the first timestamp through the last timed point.
        if (previous && trackTimes) timedMeters += distance(previous, point);
        previous = point;
      }
    } else throw new ImportError("Choose Apple Health export.xml, GPX tracks or TCX activities.");
  };
  xml.ontext = (chunk) => {
    if (current && ["Lap", "trk", "trkpt"].includes(tags.at(-2) ?? "")) {
      if (text.length + chunk.length > 65536) throw new ImportError("A workout field is too long.");
      text += chunk;
    }
  };
  xml.onclosetag = () => {
    const name = tags.pop();
    const parent = tags.at(-1);
    if (!current) return;
    if (current.source === "Apple Health" && name === "Workout" && parent === "HealthData")
      finish();
    else if (current.source === "TCX") {
      if (parent === "Lap") {
        if (name === "TotalTimeSeconds") lapSeconds = measurement(text);
        if (name === "DistanceMeters") lapDistance = measurement(text);
        if (name === "Calories") lapEnergy = measurement(text);
      }
      if (name === "Lap" && parent === "Activity") {
        if (lapSeconds === undefined) throw new ImportError("Each TCX lap needs a duration.");
        current.durationSeconds += lapSeconds;
        current.distanceMeters =
          current.distanceMeters === null || lapDistance === null
            ? null
            : current.distanceMeters + lapDistance;
        current.caloriesKcal =
          current.caloriesKcal === null || lapEnergy === null
            ? null
            : current.caloriesKcal + lapEnergy;
      }
      if (name === "Activity" && parent === "Activities") finish();
    } else if (current.source === "GPX") {
      if (name === "type" && parent === "trk") current.sport = sportCode(text);
      if (name === "time" && parent === "trkpt") {
        const time = instant(text);
        if (!trackTimes++) current.instant = time;
        if (current.end !== undefined && time < current.end)
          throw new ImportError("GPX times are out of order.");
        current.end = time;
        current.distanceMeters = Math.round(timedMeters);
      }
      if (name === "trk" && parent === "gpx") {
        if (trackTimes < 2 || current.end === undefined)
          throw new ImportError("GPX tracks need at least two timed points.");
        current.durationSeconds = (current.end - current.instant) / 1000;
        finish();
      }
    }
    text = "";
  };
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (let offset = 0; offset < file.size; offset += 256 * 1024) {
    const chunk = await file.slice(offset, offset + 256 * 1024).arrayBuffer();
    xml.write(decoder.decode(chunk, { stream: true }));
  }
  xml.write(decoder.decode()).close();
  return rows;
}
