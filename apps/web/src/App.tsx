import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ApiError, getApiToken, setApiToken } from "./api";
import { MiniBars, SparkChart } from "./components/Charts";
import { NavIcon, type NavRoute } from "./components/NavIcons";
import { NotFound, TokenGate } from "./components/States";
import { SyncControl } from "./components/SyncControl";
import { isDemo } from "./demo";
import { ImportsPage } from "./imports/ImportsPage";
import { useImportedWorkouts } from "./imports/library";
import { ArchiveClock } from "./lib/archive-clock";
import { recentRange } from "./lib/time";
import { DataHealth, DataHealthView, syncStatusCopy } from "./pages/DataHealth";
import { Insights } from "./pages/Insights";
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
  ["insights", "Insights"],
  ["imports", "Imports"],
  ["health", "Data health"],
  ["settings", "Settings"],
];

export function App() {
  const [page, setPage] = useState(() => pageFromLocation());
  const [theme, setTheme] = useState<"light" | "dark">(() => preferredTheme());
  const [hasToken, setHasToken] = useState(() => getApiToken() !== null);
  const queryClient = useQueryClient();
  const status = useQuery(statusQueryOptions());
  const [refreshedAt, setRefreshedAt] = useState(() => new Date());
  const local = !isDemo && status.data?.network?.exposure === "loopback";
  const resolvingImports = page === "imports" && !isDemo && !status.data;
  const routes = navigation.filter(
    ([key]) => (key !== "imports" || local) && (!isDemo || key !== "settings"),
  );

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    const onPopState = () => setPage(pageFromLocation());
    addEventListener("popstate", onPopState);
    return () => removeEventListener("popstate", onPopState);
  }, []);

  const navigate = (next: NavRoute) => {
    history.pushState(null, "", isDemo ? `#/${next}` : next === "overview" ? "/" : `/${next}`);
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

  const pageLabel = routes.find(([key]) => key === page)?.[1];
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
        <Navigation routes={routes} page={page} navigate={navigate} />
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
            <span className="eyebrow">
              {isDemo ? "Demo · Synthetic data" : "Private health archive"}
            </span>
            <strong>{pageLabel ?? (resolvingImports ? "Imports" : "Page not found")}</strong>
          </div>
          {isDemo ? (
            <a className="demo-link" href="https://github.com/benceHornyak/zepplens#get-started">
              Get ZeppLens ↗
            </a>
          ) : (
            <SyncControl onRefresh={setRefreshedAt} />
          )}
          <button
            className="icon-button"
            aria-label={`Use ${theme === "light" ? "dark" : "light"} theme`}
            onClick={() => {
              const next = theme === "light" ? "dark" : "light";
              setTheme(next);
              localStorage.setItem("zepplens-theme", next);
            }}
            type="button"
          >
            {theme === "light" ? "◐" : "◑"}
          </button>
        </header>
        <main id="main-content" tabIndex={-1}>
          {isUnauthorized ? (
            <TokenGate hadToken={hasToken} onClear={handleClearToken} onUnlock={handleUnlock} />
          ) : (
            <ArchiveClock.Provider value={{ refreshedAt, bounds: status.data?.workoutBounds }}>
              {page === "overview" && <Overview status={status} />}
              {page === "metrics" && <MetricsPage />}
              {page === "sleep" && <SleepPage />}
              {(page === "workouts" || page === "insights") && (
                <HistoryPage page={page} local={local} />
              )}
              {page === "imports" && local && (
                <ImportsPage onWorkouts={() => navigate("workouts")} />
              )}
              {resolvingImports && (
                <p role="status">
                  {status.isError
                    ? "Unable to verify dashboard access. Retrying…"
                    : "Checking dashboard access…"}
                </p>
              )}
              {page === "health" && <DataHealth status={status.data} />}
              {page === "settings" && !isDemo && (
                <Settings
                  hasToken={hasToken}
                  network={status.data?.network}
                  onClearToken={handleClearToken}
                  theme={theme}
                />
              )}
              {pageLabel === undefined && !resolvingImports && (
                <NotFound onHome={() => navigate("overview")} path={location.pathname} />
              )}
            </ArchiveClock.Provider>
          )}
        </main>
      </div>
    </div>
  );
}

const mobileTabs = new Set<NavRoute>(["overview", "sleep", "workouts", "insights"]);
const mobileQuery = "(max-width: 640px)";

function subscribeMobile(update: () => void) {
  const media = matchMedia(mobileQuery);
  media.addEventListener("change", update);
  return () => media.removeEventListener("change", update);
}

function Navigation({
  routes,
  page,
  navigate,
}: {
  routes: typeof navigation;
  page: string;
  navigate: (next: NavRoute) => void;
}) {
  const mobile = useSyncExternalStore(
    subscribeMobile,
    () => matchMedia(mobileQuery).matches,
    () => false,
  );
  const menu = useRef<HTMLDivElement>(null);
  const extra = routes.filter(([key]) => !mobileTabs.has(key));
  const active = extra.some(([key]) => page === key);
  useEffect(() => {
    if (page) menu.current?.hidePopover();
  }, [page]);

  function destination([key, label]: (typeof navigation)[number]) {
    return (
      <button
        aria-current={page === key ? "page" : undefined}
        className={page === key ? "nav-item active" : "nav-item"}
        key={key}
        onClick={() => {
          menu.current?.hidePopover();
          navigate(key);
        }}
        type="button"
      >
        <NavIcon page={key} />
        {label}
      </button>
    );
  }
  return (
    <nav>
      {routes.filter(([key]) => !mobile || mobileTabs.has(key)).map(destination)}
      {mobile && (
        <>
          <button
            type="button"
            className={active ? "nav-item active" : "nav-item"}
            popoverTarget="more-navigation"
          >
            <svg className="nav-icon" aria-hidden="true" viewBox="0 0 20 20" fill="currentColor">
              <circle cx="3" cy="10" r="1.8" />
              <circle cx="10" cy="10" r="1.8" />
              <circle cx="17" cy="10" r="1.8" />
            </svg>
            More
          </button>
          <div ref={menu} id="more-navigation" className="more-navigation" popover="auto">
            {extra.map(destination)}
          </div>
        </>
      )}
    </nav>
  );
}

function HistoryPage({ page, local }: { page: string; local: boolean }) {
  const workouts = useImportedWorkouts(local);
  return page === "workouts" ? (
    <WorkoutsPage importedWorkouts={workouts} />
  ) : (
    <Insights importedWorkouts={workouts} local={local} />
  );
}

function pageFromLocation() {
  if (isDemo) return location.hash.startsWith("#/") ? location.hash.slice(2) : "overview";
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
