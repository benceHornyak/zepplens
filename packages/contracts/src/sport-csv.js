// Zepp SPORT.csv uses numeric columns and offset timestamps. Reject other dialects.
export function readWorkouts(text) {
  const rows = text
    .replace(/^\uFEFF/, "")
    .trim()
    .split(/\r?\n/);
  if (rows.length < 2 || rows.length > 50001) throw new Error("No records or too many rows");
  function columns(row) {
    if (row.length > 4096) throw new Error("Long row");
    return row.split(",").map((part) => {
      const field = part.trim().replace(/^"([^"]*)"$/, "$1");
      if (field.includes('"')) throw new Error("Unsupported quoting");
      return field;
    });
  }
  const header = columns(rows.shift());
  const indexes = ["type", "startTime", "sportTime(s)", "distance(m)"].map((key) => {
    const index = header.indexOf(key);
    if (index < 0 || header.lastIndexOf(key) !== index) throw new Error("Invalid header");
    return index;
  });
  const energyIndex = header.indexOf("calories(kcal)");
  const records = rows.map((row) => {
    const fields = columns(row);
    if (fields.length !== header.length) throw new Error("Column mismatch");
    const [sport, start, duration, distance] = indexes.map((index) => fields[index]);
    const energy = fields[energyIndex];
    const match = /^(\d{4}-\d{2}-\d{2})[ T](\d\d:\d\d:\d\d)\s?(Z|[+-]\d\d:?\d\d)$/.exec(start);
    if (!match || !/^\d{1,6}$/.test(sport)) throw new Error("Invalid workout");
    const [, date, time, offset] = match;
    const stamp = `${date}T${time}`;
    const instant = Date.parse(stamp + offset.replace(/^(.[0-9]{2})([0-9]{2})$/, "$1:$2"));
    if (!Number.isFinite(instant) || new Date(`${stamp}Z`).toISOString().slice(0, 19) !== stamp)
      throw new Error("Invalid date");
    const numeric = /^\d{1,9}(?:\.\d+)?$/;
    if (
      !numeric.test(duration) ||
      (distance !== "" && !numeric.test(distance)) ||
      (energy && !numeric.test(energy))
    )
      throw new Error("Invalid measurement");
    return {
      sport,
      date,
      instant,
      seconds: Number(duration),
      calories: energy ? Number(energy) : null,
      meters: distance === "" ? null : Number(distance),
    };
  });
  return records.sort((a, b) => b.instant - a.instant);
}
