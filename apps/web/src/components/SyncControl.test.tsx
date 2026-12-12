import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { SyncControl } from "./SyncControl";

function render(exposure: "loopback" | "lan", phase = "ready") {
  const client = new QueryClient();
  client.setQueryData(["status"], { network: { exposure } });
  client.setQueryData(["dashboard-sync"], { phase, batches: 12, id: 1 });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <SyncControl />
    </QueryClientProvider>,
  );
}

test("restricts sync controls to the local dashboard", () => {
  expect(render("lan")).toBe("");
  expect(render("loopback")).toContain("Sync options and import history");
  expect(render("loopback")).toContain("Choose a start date");
});

test("a running sync offers progress and cancellation instead of another import", () => {
  const html = render("loopback", "running");
  expect(html).toContain("Syncing · 12");
  expect(html).toContain("Stop sync");
  expect(html).not.toContain("Choose a start date");
});
