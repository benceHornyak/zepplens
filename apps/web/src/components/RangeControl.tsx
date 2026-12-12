import type { RangeDays } from "../lib/time";

const rangeOptions: readonly { days: RangeDays; label: string }[] = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
];

export function RangeControl({
  value,
  onChange,
  label = "Date range",
}: {
  value: RangeDays;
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
