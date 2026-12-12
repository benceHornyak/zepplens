import { expect, test } from "bun:test";
import { crc32, deflateRawSync } from "node:zlib";
import { workoutSchema } from "@zepplens/contracts";
import { yearSummary } from "../lib/insights";
import { mergeWorkouts, workoutRecords } from "../lib/workout-history";

import { previewFiles } from "./parse";

const csv =
  "type,startTime,sportTime(s),distance(m),calories(kcal)\n1,2025-03-01 09:00:00 +0100,2450,8200,395";
const start = "2025-03-01T08:00:00Z";

// One ZIP entry with independently computed checksums and offsets.
function zip({
  name = "Zepp/SPORT/SPORT.csv",
  store = false,
  encrypted = false,
  crc = crc32(csv),
  size = csv.length,
} = {}) {
  const local = Buffer.alloc(30);
  const dir = Buffer.alloc(46);
  const end = Buffer.alloc(22);
  const payload = store ? Buffer.from(csv) : deflateRawSync(csv);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(encrypted ? 1 : 0, 6);
  local.writeUInt16LE(store ? 0 : 8, 8);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(payload.length, 18);
  local.writeUInt32LE(size, 22);
  local.writeUInt16LE(name.length, 26);
  dir.writeUInt32LE(0x02014b50);
  local.copy(dir, 6, 4, 30);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(dir.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + payload.length, 16);
  return new File([local, name, new Uint8Array(payload), dir, name, end], "zepp.zip");
}

test("Zepp imports stored and deflated nested CSVs, deduplicating repeated exports", async () => {
  const preview = await previewFiles([
    zip(),
    zip({ name: "sport_20250101_20250331.csv", store: true }),
    new File([csv], "SPORT.csv"),
  ]);
  expect(preview.total).toBe(3);
  expect(preview.workouts).toHaveLength(1);
  const row = preview.workouts[0];
  if (!row) throw new Error("Missing row");
  const { source, ...workout } = row;
  expect(source).toBe("Zepp export");
  expect(workoutSchema.parse(workout)).toMatchObject({
    sport: "1",
    startedAt: "2025-03-01T08:00:00.000Z",
    distanceMeters: 8200,
    caloriesKcal: 395,
  });
});

test("rejects encrypted, damaged, oversized and unrelated exports before saving", async () => {
  for (const [file, message] of [
    [zip({ encrypted: true }), "encrypted"],
    [zip({ crc: 0 }), "checksum"],
    [zip({ size: 9000000 }), "8 MiB"],
    [zip({ size: 5 }), "size check"],
    [zip({ name: "session.csv" }), "No SPORT.csv"],
    [new File(["bad"], "wrong.zip"), "ZIP"],
    [new File([csv.replace("2450", "-1")], "SPORT.csv"), "SPORT.csv"],
  ] as const)
    await expect(previewFiles([file])).rejects.toThrow(message);
});

test("TCX sums lap summaries without doubling trackpoint data or filling missing calories", async () => {
  const file = new File(
    [
      `<TrainingCenterDatabase><Activities><Activity Sport="Biking">
  <Lap StartTime="${start}"><TotalTimeSeconds>100</TotalTimeSeconds><DistanceMeters>500</DistanceMeters>
  <Calories>45</Calories><Track><Trackpoint><DistanceMeters>500</DistanceMeters></Trackpoint></Track></Lap>
  <Lap StartTime="2025-03-01T08:01:40Z"><TotalTimeSeconds>120</TotalTimeSeconds><DistanceMeters>600</DistanceMeters></Lap>
  </Activity></Activities></TrainingCenterDatabase>`,
    ],
    "activity.tcx",
  );
  expect((await previewFiles([file])).workouts[0]).toMatchObject({
    source: "TCX",
    sport: "9",
    distanceMeters: 1100,
    durationSeconds: 220,
    caloriesKcal: null,
  });
});

test("GPX computes segment distance, drops coordinates and names, and preserves fractional time", async () => {
  const file = new File(
    [
      `<gpx><trk><name>private track</name><type>running</type><trkseg>
  <trkpt lat="0" lon="0"><time>${start}</time></trkpt>
  <trkpt lat="0.01" lon="0"><time>2025-03-01T08:06:00.500Z</time></trkpt></trkseg>
  <trkseg><trkpt lat="13.141592" lon="0"><time>2025-03-01T08:07:00.500Z</time></trkpt></trkseg></trk></gpx>`,
    ],
    "track.gpx",
  );
  const rows = (await previewFiles([file])).workouts;
  expect(rows[0]).toMatchObject({
    source: "GPX",
    sport: "1",
    durationSeconds: 420.5,
    distanceMeters: 1112,
  });
  expect(JSON.stringify(rows)).not.toContain("13.141592");
  expect(JSON.stringify(rows)).not.toContain("private track");
});

test("Apple Health reads only workouts, preserving elapsed time, active duration and miles", async () => {
  const xml = `<?xml version="1.0"?><!DOCTYPE HealthData [<!ELEMENT HealthData ANY>]>
  <HealthData><Record type="ignored" value="sensitive"/>
  <Workout workoutActivityType="HKWorkoutActivityTypeWalking" duration="28" durationUnit="min"
    startDate="2025-03-01 09:00:00 +0100" endDate="2025-03-01 09:30:00 +0100">
    <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" sum="2" unit="mi"/>
    <WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" sum="145" unit="kcal"/>
  </Workout></HealthData>`;
  const result = await previewFiles([new File([xml], "export.xml")]);
  expect(result.workouts).toHaveLength(1);
  expect(result.workouts[0]).toMatchObject({
    sport: "Walking",
    durationSeconds: 1680,
    endedAt: "2025-03-01T08:30:00.000Z",
    distanceMeters: 3218.688,
    caloriesKcal: 145,
  });
  expect(JSON.stringify(result)).not.toContain("sensitive");
});

test("invalid XML or ambiguous timestamps abort the whole selection", async () => {
  for (const xml of [
    '<!DOCTYPE gpx SYSTEM "https://example.invalid/test"><gpx/>',
    "<HealthData><Record/></HealthData>",
    "<gpx><trk/></gpx>",
    '<HealthData><Workout startDate="2025-01-01 01:00:00"/></HealthData>',
    "<gpx><trk><trkseg></trk></gpx>",
  ])
    await expect(previewFiles([zip(), new File([xml], "bad.xml")])).rejects.toThrow();
});

test("XML accepts Cal and bounded scientific notation without allowing nonfinite measurements", async () => {
  const apple = (n: string) =>
    new File(
      [
        `<HealthData><Workout startDate="${start}" endDate="2025-03-01T08:30:00Z">
    <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" unit="km" sum="${n}"/>
    <WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" unit="Cal" sum="3.45e2"/>
    </Workout></HealthData>`,
      ],
      "export.xml",
    );
  expect((await previewFiles([apple("3.5e-05")])).workouts[0]).toMatchObject({ caloriesKcal: 345 });
  expect((await previewFiles([apple("1.5e0")])).workouts[0]?.distanceMeters).toBe(1500);
  for (const n of ["-1", "1e999", "NaN", "Infinity"])
    await expect(previewFiles([apple(n)])).rejects.toThrow();
});

function point(lon: number, time?: string) {
  return `<trkpt lat="0" lon="${lon}">${time ? `<time>2025-01-03T${time}Z</time>` : ""}</trkpt>`;
}
function gpx(points: string, type = "") {
  return new File([`<gpx><trk>${type}<trkseg>${points}</trkseg></trk></gpx>`], "run.gpx");
}

test("untimed endpoints cannot create a fastest 5K from only 556 timed metres", async () => {
  const track = gpx(
    point(0) + point(0.02, "10:00:00") + point(0.025, "10:03:00") + point(0.045),
    "<type>running</type>",
  );
  const { workouts } = await previewFiles([track]);
  expect(workouts[0]?.distanceMeters).toBe(556);
  expect(workoutRecords(workouts).fastest5?.durationSeconds).toBeUndefined();
});

test("one run exported by Zepp and as untyped GPX counts once", async () => {
  const track = gpx(point(0, "10:00:00") + point(0.045, "10:30:00"));
  const csv = new File(
    ["type,startTime,sportTime(s),distance(m)\n1,2025-01-03 10:00:00 +0000,1800,5004"],
    "SPORT.csv",
  );
  const { workouts } = await previewFiles([track, csv]);
  const all = mergeWorkouts([], workouts, {
    startAt: "2025-01-01T00:00:00.000Z",
    endAt: "2026-01-01T00:00:00.000Z",
  });
  expect(all[0]?.sport).toBe("1");
  expect(yearSummary(all)).toMatchObject({ count: 1, seconds: 1800, meters: 5004 });
});
