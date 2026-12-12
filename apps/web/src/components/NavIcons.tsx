export type NavRoute =
  | "overview"
  | "metrics"
  | "sleep"
  | "workouts"
  | "health"
  | "insights"
  | "imports"
  | "settings";

export function NavIcon({ page }: { page: NavRoute }) {
  return (
    <svg
      aria-hidden="true"
      className="nav-icon"
      fill="none"
      height="18"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.75"
      viewBox="0 0 20 20"
      width="18"
    >
      {page === "overview" && (
        <>
          <rect height="6" rx="1.5" width="6" x="2.5" y="2.5" />
          <rect height="6" rx="1.5" width="6" x="11.5" y="2.5" />
          <rect height="6" rx="1.5" width="6" x="2.5" y="11.5" />
          <rect height="6" rx="1.5" width="6" x="11.5" y="11.5" />
        </>
      )}
      {page === "metrics" && (
        <>
          <path d="M2.5 15.5h15" />
          <path d="M3.5 11.5l3.5-4 3.5 2.5 4.5-6" />
          <circle cx="7" cy="7.5" fill="currentColor" r="1" />
          <circle cx="15" cy="4" fill="currentColor" r="1" />
        </>
      )}
      {page === "sleep" && <path d="M15.5 12.2A6.2 6.2 0 0 1 7.8 4.5a6.5 6.5 0 1 0 7.7 7.7Z" />}
      {page === "workouts" && (
        <>
          <circle cx="10" cy="11" r="6" />
          <path d="M10 8v3l2 1.5" />
          <path d="M8 2.5h4" />
          <path d="M14.5 5.5l1.5-1.5" />
        </>
      )}
      {page === "insights" && (
        <>
          <rect x="2" y="4" width="16" height="14" rx="3" />
          <path d="M6 2v4m8-4v4M2 9h16M6 13h1m3 0h1m3 0h.5" />
        </>
      )}
      {page === "imports" && (
        <path d="M10 13V2m-4 4 4-4 4 4M3 11v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" />
      )}
      {page === "health" && (
        <>
          <path d="M10 2.5 16 5v4.5c0 3.7-2.5 6.7-6 8-3.5-1.3-6-4.3-6-8V5l6-2.5Z" />
          <path d="M7.2 10.2 9.2 12.2 13 8.2" />
        </>
      )}
      {page === "settings" && (
        <>
          <path d="M3 5.5h4" />
          <path d="M11 5.5h6" />
          <circle cx="9" cy="5.5" r="2" />
          <path d="M3 10h9" />
          <path d="M16 10h1" />
          <circle cx="14" cy="10" r="2" />
          <path d="M3 14.5h3" />
          <path d="M10 14.5h7" />
          <circle cx="8" cy="14.5" r="2" />
        </>
      )}
    </svg>
  );
}
