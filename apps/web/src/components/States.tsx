import { type FormEvent, useState } from "react";

export function NotFound({ path, onHome }: { path: string; onHome: () => void }) {
  return (
    <div className="page-stack">
      <section className="page-title">
        <span className="kicker">Unknown page</span>
        <h1>Page not found</h1>
        <p>
          ZeppLens has no page at <code>{path}</code>.
        </p>
        <button className="text-button" onClick={onHome} type="button">
          Go to Overview
        </button>
      </section>
    </div>
  );
}

export function HonestEmpty({ title, body }: { title: string; body: string }) {
  return (
    <section className="empty-state">
      <span aria-hidden="true">○</span>
      <div>
        <h2>{title}</h2>
        <p>{body}</p>
      </div>
    </section>
  );
}

export const demoUrl = "https://bencehornyak.github.io/zepplens/demo.html";

/** The next step for an archive that has never been synced: connect Zepp from the terminal. */
export function ConnectZepp() {
  return (
    <section aria-labelledby="connect-zepp-heading" className="empty-state connect-zepp">
      <span aria-hidden="true">○</span>
      <div>
        <h2 id="connect-zepp-heading">Connect your Zepp account</h2>
        <p>
          Nothing has been synced yet. In a terminal, run <code>zepplens setup --open</code> to
          connect your account and import your history.
        </p>
        <p>
          Just looking around? Explore the{" "}
          <a href={demoUrl} rel="noreferrer" target="_blank">
            demo dashboard
          </a>{" "}
          with sample data.
        </p>
      </div>
    </section>
  );
}

export function LoadingState() {
  return (
    <div className="loading-state" aria-live="polite" role="status">
      <i />
      <i />
      <i />
      <span>Reading the local archive…</span>
    </div>
  );
}

export function ErrorState({ onRetry }: { onRetry?: (() => void) | undefined }) {
  return (
    <section className="error-state" role="alert">
      <strong>The local archive could not be read.</strong>
      <span>Check that ZeppLens is still serving and try again.</span>
      {onRetry && (
        <button className="text-button" onClick={onRetry} type="button">
          Retry
        </button>
      )}
    </section>
  );
}

export function TokenGate({
  hadToken = false,
  onClear,
  onUnlock,
}: {
  hadToken?: boolean;
  onClear?: (() => void) | undefined;
  onUnlock: (token: string) => void;
}) {
  const [token, setToken] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = token.trim();
    if (!trimmed) {
      setValidationError("Enter a bearer token to unlock the dashboard.");
      return;
    }
    setValidationError(null);
    setToken("");
    onUnlock(trimmed);
  };

  return (
    <div className="page-stack">
      <section aria-labelledby="token-gate-heading" className="panel token-gate">
        <span className="kicker">Authenticated LAN API</span>
        <h1 id="token-gate-heading">Unlock local archive</h1>
        <p>
          This ZeppLens server requires an API bearer token. The token stays only in browser memory
          for this session and is never stored in localStorage, sessionStorage, or cookies.
        </p>
        {hadToken && (
          <p className="token-gate-error" role="alert">
            The active bearer token was rejected (401). Enter a valid token to continue.
          </p>
        )}
        {validationError && (
          <p className="token-gate-error" role="alert">
            {validationError}
          </p>
        )}
        <form className="token-gate-form" onSubmit={handleSubmit}>
          <label htmlFor="api-token-input">API bearer token</label>
          <div className="token-gate-controls">
            <input
              autoComplete="off"
              id="api-token-input"
              name="apiToken"
              onChange={(event) => setToken(event.target.value)}
              placeholder="Paste bearer token"
              type="password"
              value={token}
            />
            <button className="text-button primary" type="submit">
              Unlock
            </button>
            {hadToken && onClear && (
              <button className="text-button" onClick={onClear} type="button">
                Clear token
              </button>
            )}
          </div>
        </form>
      </section>
    </div>
  );
}
