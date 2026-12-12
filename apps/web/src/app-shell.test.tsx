import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { App } from "./App";

const browserGlobals = ["location", "localStorage", "matchMedia"] as const;

function renderAt(pathname: string, client = new QueryClient()) {
  const globals = globalThis as Record<string, unknown>;
  globals.location = new URL(`http://127.0.0.1:43921${pathname}`);
  globals.localStorage = { getItem: () => null, setItem: () => undefined };
  globals.matchMedia = () => ({ matches: false });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  for (const name of browserGlobals) delete (globalThis as Record<string, unknown>)[name];
});

describe("app shell", () => {
  test("imports waits for status and keeps a confirmed local route during a failed refetch", async () => {
    const client = new QueryClient();
    expect(renderAt("/imports", client)).toContain("Checking dashboard access");
    client.setQueryData(["status"], { lastSync: null, network: { exposure: "loopback" } });
    await expect(
      client.fetchQuery({
        queryKey: ["status"],
        queryFn: async () => {
          throw new Error("offline");
        },
        retry: false,
      }),
    ).rejects.toThrow("offline");
    const html = renderAt("/imports", client);
    expect(html).toContain("Import workouts");
    expect(html).not.toContain("Page not found");
  });
  test("only a loopback dashboard exposes the browser import library", () => {
    const client = new QueryClient();
    client.setQueryData(["status"], { lastSync: null, network: { exposure: "lan" } });
    expect(renderAt("/imports", client)).toContain("Page not found");
    client.setQueryData(["status"], { lastSync: null, network: { exposure: "loopback" } });
    const html = renderAt("/imports", client);
    expect(html).toContain("<strong>Imports</strong>");
    expect(html.match(/class="nav-icon"/g)).toHaveLength(8);
  });

  test("an unknown route shows a not-found state whose title matches the content", () => {
    const html = renderAt("/foo");
    expect(html).toContain("<strong>Page not found</strong>");
    expect(html).toContain("<h1>Page not found</h1>");
    expect(html).toContain("/foo");
    expect(html).toContain("Go to Overview");
    expect(html).not.toContain("<strong>Overview</strong>");
    expect(html).not.toContain('aria-current="page"');
  });

  test("known routes keep their title and render content", () => {
    const html = renderAt("/sleep");
    expect(html).toContain("<strong>Sleep</strong>");
    expect(html).toContain("Sleep archive");
    expect(html).not.toContain("Page not found");
  });

  test("the active sidebar button is announced as the current page", () => {
    const html = renderAt("/sleep");
    const current = [...html.matchAll(/<button[^>]*aria-current="page"[^>]*>.*?<\/button>/g)];
    expect(current.length).toBe(1);
    expect(current[0]?.[0]).toContain("Sleep");
    expect(current[0]?.[0]).toContain("nav-item active");
    const overview = renderAt("/");
    expect(overview).toMatch(/<button[^>]*aria-current="page"[^>]*>.*?Overview<\/button>/);
  });

  test("the archive count names stored metric points, not observations", () => {
    const client = new QueryClient();
    client.setQueryData(["status"], {
      counts: { coverage: 4, metrics: 12, rawRecords: 3 },
      lastSync: null,
    });
    const html = renderAt("/", client)
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ");
    expect(html).toContain(
      "12 stored metric points Observed values and missing markers alike. 3 raw provenance records retained locally",
    );
    expect(html).not.toContain("normalized observations");
  });

  test("the document has exactly one main landmark", () => {
    const indexHtml = readFileSync(join(import.meta.dir, "..", "index.html"), "utf8");
    expect(indexHtml).toContain('<div id="root"></div>');
    expect(indexHtml).not.toContain("<main");
    expect(renderAt("/").match(/<main\b/g)?.length).toBe(1);
  });
});
