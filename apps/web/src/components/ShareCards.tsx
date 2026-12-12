import type { Workout } from "@zepplens/contracts";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isDemo } from "../demo";
import type { YearSummary } from "../lib/insights";
import { formatDuration, pace, sportLabel } from "../lib/workout-history";

interface Poster {
  title: string;
  feature: string;
  unit: string;
  stats: [string, string][];
  footer: string;
}
export function workoutPoster(w: Workout): Poster {
  const distance = w.distanceMeters;
  return {
    title: sportLabel(w.sport),
    feature: distance === null ? formatDuration(w.durationSeconds) : (distance / 1000).toFixed(2),
    unit: distance === null ? "duration" : "km",
    stats: [
      ["Duration", formatDuration(w.durationSeconds)],
      ["Pace", pace(w) ?? "—"],
      ["Climb", w.ascentMeters === null ? "—" : `${Math.round(w.ascentMeters)} m`],
    ],
    footer: "Workout summary",
  };
}
export function yearPoster(year: number, s: YearSummary): Poster {
  return {
    title: `My ${year}`,
    feature: String(s.days.size),
    unit: "active days",
    stats: [
      ["Workouts", String(s.count)],
      ["Hours", (s.seconds / 3600).toFixed(1)],
      ["Known km", s.meters === null ? "—" : (s.meters / 1000).toFixed(1)],
    ],
    footer: "Recorded workouts",
  };
}
function paint(canvas: HTMLCanvasElement, poster: Poster) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const ink = "#fbf8ed",
    muted = "#c3bdb0",
    accent = "#ff6937";
  ctx.fillStyle = "#191916";
  ctx.fillRect(0, 0, 1080, 1350);
  function label(text: string, x: number, y: number, size: number, color = ink, max = 924) {
    if (!ctx) return;
    ctx.font = `550 ${size}px "DM Sans", sans-serif`;
    ctx.fillStyle = color;
    ctx.fillText(text, x, y, max);
  }
  // Print-like contour lines. No location or sensor traces are drawn.
  ctx.save();
  ctx.translate(772, 379);
  ctx.rotate(-0.43);
  for (let i = 0; i < 55; i++) {
    ctx.beginPath();
    for (let n = 0; n <= 300; n++) {
      const angle = (n / 300) * Math.PI * 2;
      const r =
        (58 + 6.6 * i) *
        (1 + 0.12 * Math.sin(3 * angle + i * 0.03) + 0.055 * Math.cos(5 * angle - i * 0.05));
      const x = r * Math.cos(angle) * 1.24,
        y = r * Math.sin(angle) * 0.83;
      if (n === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.4;
    ctx.stroke();
  }
  ctx.restore();
  label("ZeppLens", 78, 110, 52);
  label(poster.title, 78, 743, 78, ink);
  label(poster.feature, 68, 952, 207);
  label(poster.unit, 82, 1020, 44, accent);
  ctx.fillStyle = "#54524b";
  ctx.fillRect(78, 1075, 924, 2);
  for (const [index, [name, value]] of poster.stats.entries()) {
    const x = 78 + index * 321;
    label(name, x, 1145, 34, muted, 295);
    label(value, x, 1217, 56, ink, 298);
  }
  label(isDemo ? "SAMPLE DATA" : poster.footer, 78, 1301, 27, muted);
}
function ShareCard({ poster, kind }: { poster: Poster; kind: "workout" | "year" }) {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!open || !dialog.current || !canvas.current) return;
    if (!dialog.current.open) dialog.current.showModal();
    paint(canvas.current, poster);
  }, [open, poster]);
  function save() {
    canvas.current?.toBlob((blob) => {
      if (!blob) return;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `zepplens-${kind}.png`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    });
  }
  return (
    <>
      <button className="text-button poster-open" type="button" onClick={() => setOpen(true)}>
        Share {kind} ↗
      </button>
      {open &&
        createPortal(
          <dialog
            className="poster-dialog"
            ref={dialog}
            onClose={() => setOpen(false)}
            aria-label="Share card preview"
          >
            <canvas
              ref={canvas}
              width="1080"
              height="1350"
              aria-label={`${poster.title} · ${poster.feature} ${poster.unit}`}
            />
            <p>Only the details above appear in the image. Nothing is posted automatically.</p>
            <div className="poster-actions">
              <button type="button" className="text-button" onClick={() => dialog.current?.close()}>
                Close
              </button>
              <button type="button" className="text-button primary" onClick={save}>
                Save PNG ↓
              </button>
            </div>
          </dialog>,
          document.body,
        )}
    </>
  );
}
export function ShareWorkout({ workout }: { workout: Workout }) {
  return <ShareCard kind="workout" poster={workoutPoster(workout)} />;
}
export function ShareYear({ year, summary }: { year: number; summary: YearSummary }) {
  return <ShareCard kind="year" poster={yearPoster(year, summary)} />;
}
