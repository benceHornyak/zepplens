import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ApiError, getApiToken, setApiToken } from "./api";
import { MiniBars, SparkChart } from "./components/Charts";
import { NavIcon, type NavRoute } from "./components/NavIcons";
import { NotFound, TokenGate } from "./components/States";
import { recentRange } from "./lib/time";
import { DataHealth, DataHealthView, syncStatusCopy } from "./pages/DataHealth";
import { MetricPage, MetricsPage } from "./pages/Metrics";
import { HeartRateHero, Overview } from "./pages/Overview";
import { Settings } from "./pages/Settings";
import { SleepPage } from "./pages/Sleep";
import { statusQueryOptions } from "./queries";
import { WorkoutsPage } from "./Workouts";

const navigation: readonly (readonly [NavRoute, string])[] = [
  ["overview", "Overview"],
  ["metrics", "Metrics"],
  ["sleep", "Sleep"],
  ["workouts", "Workouts"],
  ["health", "Data health"],
  ["settings", "Settings"],
];

export function App() {
  const [page, setPage] = useState(() => pageFromLocation());
  const [theme, setTheme] = useState<"light" | "dark">(() => preferredTheme());
  const [hasToken, setHasToken] = useState(() => getApiToken() !== null);
  const queryClient = useQueryClient();
  const status = useQuery(statusQueryOptions());

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("zepplens-theme", theme);
  }, [theme]);

  useEffect(() => {
    const onPopState = () => setPage(pageFromLocation());
    addEventListener("popstate", onPopState);
    return () => removeEventListener("popstate", onPopState);
  }, []);

  const navigate = (next: NavRoute) => {
    history.pushState(null, "", next === "overview" ? "/" : `/${next}`);
    setPage(next);
    document.querySelector<HTMLElement>("#main-content")?.focus({ preventScroll: true });
    scrollTo(0, 0);
  };

  const handleUnlock = (token: string) => {
    setApiToken(token);
    setHasToken(getApiToken() !== null);
    void queryClient.invalidateQueries();
  };

  const handleClearToken = () => {
    setApiToken(null);
    setHasToken(false);
    void queryClient.resetQueries();
  };

  const pageLabel = navigation.find(([key]) => key === page)?.[1];
  const isUnauthorized = status.error instanceof ApiError && status.error.status === 401;

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <aside className="sidebar" aria-label="Primary navigation">
        <div className="brand">
          <svg width="32" viewBox="0 0 40 36" aria-hidden="true" fill="#f45320">
            <path d="M7 2H40L34 9H1ZM22 11H33L17 25H6ZM6 27H39L33 34H0Z" />
          </svg>
          <span>ZeppLens</span>
        </div>
        <nav>
          {navigation.map(([key, label]) => (
            <button
              aria-current={page === key ? "page" : undefined}
              className={page === key ? "nav-item active" : "nav-item"}
              key={key}
              onClick={() => navigate(key)}
              type="button"
            >
              <NavIcon page={key} />
              {label}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <span
            className={
              status.data?.lastSync?.status === "succeeded" ? "status-dot good" : "status-dot"
            }
            aria-hidden="true"
          />
          <span>
            {isUnauthorized
              ? "Authentication required"
              : syncStatusCopy(status.data?.lastSync).sidebar}
          </span>
        </div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div>
            <span className="eyebrow">Private health archive</span>
            <strong>{pageLabel ?? "Page not found"}</strong>
          </div>
          <button
            className="icon-button"
            aria-label={`Use ${theme === "light" ? "dark" : "light"} theme`}
            onClick={() => setTheme(theme === "light" ? "dark" : "light")}
            type="button"
          >
            {theme === "light" ? "◐" : "◑"}
          </button>
        </header>
        <main id="main-content" tabIndex={-1}>
          {isUnauthorized ? (
            <TokenGate hadToken={hasToken} onClear={handleClearToken} onUnlock={handleUnlock} />
          ) : (
            <>
              {page === "overview" && <Overview status={status} />}
              {page === "metrics" && <MetricsPage />}
              {page === "sleep" && <SleepPage />}
              {page === "workouts" && <WorkoutsPage />}
              {page === "health" && <DataHealth status={status.data} />}
              {page === "settings" && (
                <Settings
                  hasToken={hasToken}
                  network={status.data?.network}
                  onClearToken={handleClearToken}
                  theme={theme}
                />
              )}
              {pageLabel === undefined && (
                <NotFound onHome={() => navigate("overview")} path={location.pathname} />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}

function pageFromLocation() {
  return location.pathname.split("/")[1] || "overview";
}

function preferredTheme(): "light" | "dark" {
  const saved = localStorage.getItem("zepplens-theme");
  if (saved === "light" || saved === "dark") return saved;
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export {
  DataHealthView,
  HeartRateHero,
  MetricPage,
  MiniBars,
  recentRange,
  Settings,
  SparkChart,
  syncStatusCopy,
};
