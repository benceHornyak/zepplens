import { calendarDateSchema, maxQueryRangeMilliseconds } from "@zepplens/contracts";
import { useState } from "react";
import { useArchiveNow } from "../lib/archive-clock";
import { type DayRange, localDate, type RangeDays, rangeHeading, recentRange } from "../lib/time";
import "./history.css";

const rangeOptions: readonly { days: RangeDays; label: string }[] = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "1 year" },
];

export function RangeControl({
  value,
  onChange,
  label = "Date range",
}: {
  value: RangeDays | null;
  onChange: (days: RangeDays) => void;
  label?: string;
}) {
  return (
    <fieldset aria-label={label} className="range-control">
      {rangeOptions.map((option) => (
        <button
          aria-pressed={value === option.days}
          className={value === option.days ? "range-button active" : "range-button"}
          key={option.days}
          onClick={() => onChange(option.days)}
          type="button"
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}

/** Inclusive local dates, expressed as half-open API timestamps across daylight-saving changes. */
export function calendarRange(from: string, to: string, now = new Date()): DayRange | null {
  if (
    !calendarDateSchema.safeParse(from).success ||
    !calendarDateSchema.safeParse(to).success ||
    from > to ||
    to > localDate(now) ||
    from < "1970-01-01"
  )
    return null;
  const start = new Date(`${from}T00:00:00`);
  const end = new Date(`${to}T00:00:00`);
  end.setDate(end.getDate() + 1);
  const endAt = new Date(Math.min(now.getTime(), end.getTime()));
  if (endAt <= start) return null;
  return { startAt: start.toISOString(), endAt: endAt.toISOString() };
}

interface CustomRange {
  range: DayRange;
  heading: string;
  all?: boolean;
}

export function useHistoryRange(initial: RangeDays, label: string, allowAll = false) {
  const [selection, setSelection] = useState<RangeDays | CustomRange>(initial);
  const [editing, setEditing] = useState(false);
  const [ends, setEnds] = useState<string[]>([]);
  const refreshed = useArchiveNow();
  const [selectedAt, setSelectedAt] = useState(refreshed);
  const now = refreshed > selectedAt ? refreshed : selectedAt;
  const selectionRange =
    typeof selection === "number"
      ? recentRange(selection, now)
      : selection.all
        ? { ...selection.range, endAt: now.toISOString() }
        : selection.range;
  const before = ends.at(-1);
  const range = before ? { ...selectionRange, endAt: before } : selectionRange;
  const heading = typeof selection === "number" ? rangeHeading(selection) : selection.heading;
  const all = typeof selection !== "number" && selection.all;
  function apply(next: RangeDays | CustomRange) {
    setEnds([]);
    setSelectedAt(new Date());
    setSelection(next);
    setEditing(false);
  }
  const controls = (
    <div className="history-range">
      <RangeControl
        value={typeof selection === "number" ? selection : null}
        onChange={apply}
        label={label}
      />
      {allowAll && (
        <button
          className="range-button"
          type="button"
          aria-pressed={!!all}
          onClick={() =>
            apply({
              range: {
                startAt: new Date("1970-01-01T00:00:00").toISOString(),
                endAt: new Date().toISOString(),
              },
              heading: "All years",
              all: true,
            })
          }
        >
          All years
        </button>
      )}
      <button
        className="range-button"
        type="button"
        aria-expanded={editing}
        aria-pressed={typeof selection !== "number" && !all}
        onClick={() => setEditing(!editing)}
      >
        Custom dates
      </button>
      {editing && <DateEditor initial={selectionRange} allowAll={allowAll} onApply={apply} />}
    </div>
  );
  // Only request another page when asked. Retain the upper bounds for navigation,
  // leaving the (potentially large) observations in the query cache.
  function pagination(olderEnd?: string) {
    const canRead = olderEnd && olderEnd > range.startAt && olderEnd < range.endAt;
    if (!before && !canRead) return null;
    return (
      <div className="history-range">
        {canRead && (
          <button
            className="text-button"
            type="button"
            onClick={() => setEnds([...ends, olderEnd])}
          >
            Earlier
          </button>
        )}
        {before && (
          <>
            <span>Before {new Date(before).toLocaleString()}</span>
            <button
              className="text-button"
              type="button"
              onClick={() => setEnds(ends.slice(0, -1))}
            >
              Newer
            </button>
          </>
        )}
      </div>
    );
  }
  return { range, heading, controls, all, pagination, resetPage: () => setEnds([]) };
}

function DateEditor({
  initial,
  allowAll,
  onApply,
}: {
  initial: DayRange;
  allowAll: boolean;
  onApply: (next: CustomRange) => void;
}) {
  const today = localDate(new Date());
  const [from, setFrom] = useState(localDate(new Date(initial.startAt)));
  const [to, setTo] = useState(localDate(new Date(Date.parse(initial.endAt) - 1)));
  const range = calendarRange(from, to);
  const error = !range
    ? "Choose dates in order through today."
    : !allowAll && Date.parse(range.endAt) - Date.parse(range.startAt) > maxQueryRangeMilliseconds
      ? "Choose up to 366 days at a time."
      : "";
  return (
    <form
      className="history-editor"
      onSubmit={(event) => {
        event.preventDefault();
        if (!range || error) return;
        onApply({ range, heading: from === to ? from : `${from} – ${to}` });
      }}
    >
      <label>
        From
        <input
          type="date"
          min="1970-01-01"
          max={today}
          value={from}
          required
          onChange={(e) => setFrom(e.target.value)}
        />
      </label>
      <label>
        Through
        <input
          type="date"
          min="1970-01-01"
          max={today}
          value={to}
          required
          onChange={(e) => setTo(e.target.value)}
        />
      </label>
      <button className="text-button" type="submit" disabled={!!error}>
        Apply
      </button>
      {error && <span role="alert">{error}</span>}
    </form>
  );
}
