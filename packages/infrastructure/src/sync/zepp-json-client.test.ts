import { expect, test } from "bun:test";
import { ZeppJsonClient } from "./zepp-json-client";

const credentials = {
  accountId: "123",
  regionOrigin: "https://api-mifit-de2.zepp.com",
  token: "synthetic-token",
};
test("transport distinguishes unavailable, rejected, redirected, malformed and oversized responses", async () => {
  for (const status of [404, 410])
    expect(
      await new ZeppJsonClient(credentials, async () => new Response(null, { status })).get(
        "/test",
        {},
      ),
    ).toBeNull();
  for (const status of [302, 401, 429, 500])
    await expect(
      new ZeppJsonClient(credentials, async () => new Response("private", { status })).get(
        "/test",
        {},
      ),
    ).rejects.toThrow(`HTTP ${status}`);
  await expect(
    new ZeppJsonClient(credentials, async () => Response.json({ code: 99 })).get("/test", {}),
  ).rejects.toThrow("application error");
  await expect(
    new ZeppJsonClient(
      credentials,
      async () => new Response("{}", { headers: { "content-length": String(17 * 1024 * 1024) } }),
    ).get("/test", {}),
  ).rejects.toThrow("too large");
});
test("transport cancellation settles even when response body ignores abort", async () => {
  const controller = new AbortController();
  const response = new Response(new ReadableStream({ start() {} }));
  const promise = new ZeppJsonClient(credentials, async () => response).get(
    "/test",
    {},
    controller.signal,
  );
  controller.abort();
  await expect(promise).rejects.toThrow();
});
