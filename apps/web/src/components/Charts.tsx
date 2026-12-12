import type { MetricObservationContract, MissingReasonContract } from "@zepplens/contracts";
import { type DayRange, localDate } from "../lib/time";

export function SparkChart({
  data,
  large = false,
}: {
  data: MetricObservationContract[] | undefined;
  large?: boolean;
}) {
  const observed = (data ?? []).filter(
    (item) => item.value.state === "observed" && typeof item.value.value === "number",
  );
  const missing = missingSummary(data);
  const missingLegend = missing && <p className="chart-missing">Missing, not drawn: {missing}</p>;
  if (observed.length < 2)
    return (
      <div className={large ? "chart empty large" : "chart empty"}>
        <span>Not enough observed points to draw a trend</span>
        {missingLegend}
      </div>
    );
  const values = observed.map((item) =>
    Number(item.value.state === "observed" ? item.value.value : 0),
  );
  const observedMin = Math.min(...values);
  const observedMax = Math.max(...values);
  // The plot keeps a zero baseline so dot heights stay proportional; the text states the observed range.
  const floor = Math.min(observedMin, 0);
  const ceiling = Math.max(observedMax, 1);
  const span = ceiling - floor || 1;
  const times = observed.map((item) => Date.parse(item.observedAt));
  const first = Math.min(...times);
  const last = Math.max(...times);
  const unit = observed[0]?.unit ?? "";
  const range = observedMin === observedMax ? `${observedMin}` : `${observedMin}–${observedMax}`;

  const width = 640;
  const height = large ? 240 : 160;
  const padLeft = 60;
  const padRight = 16;
  const padTop = 18;
  const padBottom = 18;
  const plotLeft = padLeft;
  const plotRight = width - padRight;
  const plotWidth = plotRight - plotLeft;
  const plotTop = padTop;
  const plotBottom = height - padBottom;
  const plotHeight = plotBottom - plotTop;
  const radius = observed.length > 120 ? 2.5 : large ? 4.5 : 3.5;

  const ticks = [
    { isAxis: true, value: floor, y: plotBottom },
    { isAxis: false, value: floor + span / 2, y: plotTop + plotHeight / 2 },
    { isAxis: false, value: ceiling, y: plotTop },
  ];

  return (
    <div className={large ? "chart large" : "chart"}>
      <svg
        role="img"
        aria-label={`${values.length} observations in ${unit}, range ${observedMin} to ${observedMax}. ${missing ? `Missing, not drawn: ${missing}. ` : ""}Missing intervals are not connected.`}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="xMidYMid meet"
      >
        <title>{`Observed measurements (${unit}); gaps are not connected`}</title>
        <g>
          {ticks.map((tick) => (
            <g key={tick.value}>
              <line
                className={tick.isAxis ? "axis" : "grid-line"}
                x1={plotLeft}
                x2={plotRight}
                y1={tick.y}
                y2={tick.y}
              />
              <text
                className="axis-tick"
                dominantBaseline="middle"
                textAnchor="end"
                x={plotLeft - 8}
                y={tick.y}
              >
                {formatTick(tick.value)}
              </text>
            </g>
          ))}
        </g>
        {observed.map((item, index) => (
          <circle
            key={item.observedAt}
            cx={plotLeft + (((times[index] ?? first) - first) / (last - first || 1)) * plotWidth}
            cy={plotBottom - (((values[index] ?? 0) - floor) / span) * plotHeight}
            r={radius}
            fill="currentColor"
          >
            <title>{`${new Date(item.observedAt).toLocaleString()}: ${values[index]} ${unit}`}</title>
          </circle>
        ))}
      </svg>
      {large && (
        <p className="caption">
          {`${new Date(first).toLocaleString()} — ${new Date(last).toLocaleString()} · ${range} ${unit}`}
        </p>
      )}
      {missingLegend}
    </div>
  );
}

function formatTick(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(1).replace(/\.0$/, "");
}

const missingReasonLabels: Record<MissingReasonContract, string> = {
  not_fetched: "not fetched",
  not_provided: "not provided",
  source_gap: "source gap",
  unsupported: "unsupported",
};

export function missingSummary(data: MetricObservationContract[] | undefined): string | null {
  const counts = new Map<MissingReasonContract, number>();
  for (const item of data ?? [])
    if (item.value.state === "missing")
      counts.set(item.value.reason, (counts.get(item.value.reason) ?? 0) + 1);
  const parts = (Object.keys(missingReasonLabels) as MissingReasonContract[])
    .filter((reason) => counts.has(reason))
    .map((reason) => `${counts.get(reason)} ${missingReasonLabels[reason]}`);
  return parts.length ? parts.join(", ") : null;
}

export function latestObserved(
  data?: MetricObservationContract[],
): MetricObservationContract | undefined {
  return [...(data ?? [])].reverse().find((item) => item.value.state === "observed");
}

export function observedDisplay(data?: MetricObservationContract): {
  unit: string;
  value: string;
} {
  return data?.value.state === "observed"
    ? { unit: data.unit, value: String(data.value.value) }
    : { unit: "", value: "—" };
}

export function MiniBars({
  expanded = false,
  data,
  range,
}: {
  data: MetricObservationContract[] | undefined;
  range: DayRange;
  expanded?: boolean;
}) {
  // One slot per local calendar day whose midnight falls in the window (a partial first day is left
  // out), so a day without an observation stays a visible gap and 23- or 25-hour days still get
  // exactly one slot each.
  const end = Date.parse(range.endAt);
  const day = new Date(range.startAt);
  if (day.getHours() || day.getMinutes() || day.getSeconds() || day.getMilliseconds()) {
    day.setHours(24, 0, 0, 0);
  }
  const days: string[] = [];
  for (; day.getTime() < end; day.setDate(day.getDate() + 1)) {
    days.push(localDate(day));
  }
  const slotOf = new Map(days.map((key, index) => [key, index]));
  const slots: (number | null)[] = days.map(() => null);
  const slotObservedAt: number[] = [];
  for (const item of data ?? []) {
    if (item.value.state !== "observed" || typeof item.value.value !== "number") continue;
    const at = Date.parse(item.observedAt);
    const slot = slotOf.get(localDate(new Date(at)));
    if (slot === undefined || at < (slotObservedAt[slot] ?? -Infinity)) continue;
    slotObservedAt[slot] = at;
    slots[slot] = item.value.value;
  }
  const values = slots.filter((value): value is number => value !== null);
  const floor = Math.min(0, ...values);
  const span = Math.max(0, ...values) - floor || 1;
  const bars = slots.map((value, index) => {
    const key = days[index];
    if (value === null) return <i className="gap" key={key} />;
    if (value === 0) return <i className="zero" key={key} />;
    const height = `${(((value - floor) / span) * 100).toFixed(1)}%`;
    return <i key={key} style={{ height }} />;
  });
  if (!expanded)
    return (
      <div className="mini-bars" aria-hidden="true">
        {bars}
      </div>
    );
  return (
    <div className="week-chart">
      {days.map((key, index) => (
        <div key={key}>
          <strong>
            {slots[index]?.toLocaleString() ?? (
              <span role="img" aria-label="No reading">
                —
              </span>
            )}
          </strong>
          <div className="mini-bars">{bars[index]}</div>
          <time dateTime={key}>
            {new Date(`${key}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" })}
          </time>
        </div>
      ))}
    </div>
  );
}
