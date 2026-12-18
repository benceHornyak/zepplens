import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatDuration, sportLabel } from "../lib/workout-history";
import { importQueryKey, removeWorkouts, saveWorkouts, useLibrary } from "./library";
import { ImportError, type ImportedWorkout } from "./model";
import { previewFiles } from "./parse";
import "./imports.css";

function SummaryList({ records }: { records: readonly ImportedWorkout[] }) {
  return (
    <ul className="import-list">
      {records.slice(0, 4).map((w) => (
        <li key={w.id}>
          <div>
            <strong>{sportLabel(w.sport)}</strong>
            <small>
              {new Date(w.startedAt).toLocaleDateString()} · {w.source}
            </small>
          </div>
          <span>
            {w.distanceMeters === null ? "—" : `${(w.distanceMeters / 1000).toFixed(2)} km`}
          </span>
          <span>{formatDuration(w.durationSeconds)}</span>
        </li>
      ))}
    </ul>
  );
}

export function ImportsPage({ onWorkouts }: { onWorkouts: () => void }) {
  const picker = useRef<HTMLInputElement>(null);
  const review = useRef<HTMLElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const status = useRef<HTMLDivElement>(null);
  const library = useLibrary();
  const client = useQueryClient();
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewFiles>>>();
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<string>();
  const [drag, setDrag] = useState(false);
  const saved = library.data;
  const fresh = useMemo(() => {
    const ids = new Set(saved?.map((w) => w.id));
    return preview?.workouts.filter((w) => !ids.has(w.id)) ?? [];
  }, [saved, preview]);

  useEffect(() => {
    if (error) alert.current?.scrollIntoView({ block: "nearest" });
    else if (preview) review.current?.scrollIntoView({ block: "nearest" });
    else if (message || busy) status.current?.scrollIntoView({ block: "nearest" });
  }, [error, preview, message, busy]);

  async function choose(files: FileList | null) {
    if (!files?.length || busy) return;
    const selection = Array.from(files);
    setBusy("Reading workout summaries…");
    setPreview(undefined);
    setConfirm(undefined);
    setMessage("");
    setError("");
    try {
      setPreview(await previewFiles(selection));
    } catch (reason) {
      setError(
        reason instanceof ImportError
          ? reason.message
          : "Couldn’t read this selection. Check the file format and try one file at a time.",
      );
    } finally {
      setBusy("");
    }
  }

  async function changeLibrary(remove?: string) {
    if (busy || !saved) return;
    setError("");
    setMessage("");
    setBusy("Updating this browser…");
    try {
      if (remove) {
        await removeWorkouts(
          saved.filter((w) => remove === "all" || w.source === remove).map((w) => w.id),
        );
        setMessage("Removed the selected imports. Other archives are unchanged.");
      } else {
        await saveWorkouts(fresh);
        setMessage(
          `Saved ${fresh.length.toLocaleString()} in this browser. Open Workouts to explore your history.`,
        );
      }
      setPreview(undefined);
      setConfirm(undefined);
      await client.invalidateQueries({ queryKey: importQueryKey });
    } catch {
      setError("Couldn’t update browser storage. Check site permissions and available disk space.");
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="page-stack imports">
      <section className="page-title">
        <span className="kicker">Offline library</span>
        <h1>Import workouts</h1>
        <p>
          Bring your training history together without signing in. Review the summaries before
          saving them in this browser.
        </p>
      </section>
      <section className="panel import-file">
        <button
          type="button"
          disabled={!!busy}
          onClick={() => picker.current?.click()}
          className={drag ? "import-zone dragging" : "import-zone"}
          onDragOver={(event) => {
            event.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDrag(false);
            void choose(event.dataTransfer.files);
          }}
        >
          <svg viewBox="0 0 56 48" width="56" height="48" aria-hidden="true">
            <path d="M5 38V12a3 3 0 0 1 3-3h12l5 5h22a3 3 0 0 1 3 3v21a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3Z" />
            <path d="M14 30h7l4-8 5 13 4-8 2 3h7" />
          </svg>
          <span className="import-title">Drop your files here</span>
          <span className="import-formats">
            Choose a Zepp ZIP or SPORT.csv, TCX, GPX or Apple Health XML.
          </span>
          <span className="text-button primary">Choose files</span>
        </button>
        <input
          ref={picker}
          type="file"
          aria-label="Choose workout files to import"
          accept=".zip,.csv,.tcx,.gpx,.xml"
          multiple
          hidden
          onChange={(event) => {
            void choose(event.currentTarget.files);
            event.currentTarget.value = "";
          }}
        />
        <div className="import-help">
          <h2>Where to start</h2>
          <p>
            <b>Zepp</b> · Request a personal data export, then choose its ZIP. For encrypted
            archives, unzip locally and select SPORT.csv.
          </p>
          <p>
            <b>Garmin, Polar and others</b> · Export TCX activities with lap summaries or GPX tracks
            with timestamps.
          </p>
          <p>
            <b>Apple Health</b> · Unzip your export, then select export.xml.
          </p>
          <details>
            <summary>Formats and limits</summary>
            <p>
              Up to 100 files and 50,000 workouts per import. Zepp ZIP imports read one SPORT.csv up
              to 8 MiB. Use UTF-8 with time zones. Large XML files up to 1 GiB may take a while.
            </p>
            <p>
              GPX distance is estimated between track points and duration includes pauses. Only
              workout summaries are saved. Routes, device identifiers, sleep and heart-rate samples
              stay out of this library.
            </p>
          </details>
        </div>
      </section>
      <div ref={status} role="status" className="import-status">
        {busy || message}
      </div>
      {error && (
        <p ref={alert} role="alert">
          {error}
        </p>
      )}
      {library.isError && (
        <p role="alert">
          This browser can’t open the local library. You can still preview files. Check site storage
          settings.
        </p>
      )}
      {preview && (
        <section ref={review} className="panel import-section" aria-label="Review import">
          <div className="kicker">Review import</div>
          <h2>
            {fresh.length.toLocaleString()} new {fresh.length === 1 ? "workout" : "workouts"}
          </h2>
          <p>
            {preview.total.toLocaleString()} read ·{" "}
            {(preview.total - fresh.length).toLocaleString()} duplicates skipped by sport, start
            time, duration and distance in this library.
          </p>
          <SummaryList records={fresh} />
          {fresh.length > 4 && <p>Showing the four most recent workouts.</p>}
          <p>
            Saving keeps summaries in this browser profile at this site and port. Anyone using this
            profile can view them. Clearing site data removes them. Your Zepp database, backups and
            MCP tools stay separate.
          </p>
          <div className="import-actions">
            <button
              type="button"
              className="text-button primary"
              disabled={!fresh.length || !!busy || !saved}
              onClick={() => changeLibrary()}
            >
              Save to this browser
            </button>
            <button
              type="button"
              className="text-button"
              disabled={!!busy}
              onClick={() => setPreview(undefined)}
            >
              Discard preview
            </button>
          </div>
        </section>
      )}
      {saved && saved.length > 0 && (
        <section className="panel import-section">
          <div className="kicker">Saved in this browser</div>
          <h2>
            {saved.length.toLocaleString()} imported {saved.length === 1 ? "workout" : "workouts"}
          </h2>
          <p>
            Open{" "}
            <button type="button" className="text-button" onClick={onWorkouts}>
              Workouts
            </button>{" "}
            to review your sessions. Choose a date range that includes your imports. Near-duplicates
            from different sources may affect totals.
          </p>
          {Array.from(new Set(saved.map((w) => w.source))).map((source) => (
            <div className="import-row" key={source}>
              <strong>
                {source} · {saved.filter((w) => w.source === source).length.toLocaleString()}
              </strong>
              <button
                type="button"
                className="text-button"
                disabled={!!busy}
                onClick={() => setConfirm(source)}
              >
                Remove {source}
              </button>
            </div>
          ))}
          {confirm ? (
            <div className="import-actions">
              <p>
                Remove {confirm === "all" ? "all imported workouts" : `all ${confirm} imports`} from
                this browser? This cannot be undone.
              </p>
              <button
                type="button"
                className="text-button"
                disabled={!!busy}
                onClick={() => setConfirm(undefined)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="text-button primary"
                disabled={!!busy}
                onClick={() => changeLibrary(confirm)}
              >
                Confirm removal
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="text-button"
              disabled={!!busy}
              onClick={() => setConfirm("all")}
            >
              Clear imported workouts
            </button>
          )}
        </section>
      )}
    </div>
  );
}
