import { expect, test } from "bun:test";
import { ZeppBandDataSource } from "./zepp-band-data-source";

test("band heart samples use source UTC offset and preserve sentinel gaps", async () => {
  const bytes = new Uint8Array(1440);
  bytes[0] = 70;
  bytes[1] = 255;
  bytes[2] = 80;
  bytes[3] = 254;
  bytes[4] = 1;
  const source = new ZeppBandDataSource(
    { accountId: "123", regionOrigin: "https://api-mifit-de2.zepp.com", token: "test" },
    {
      now: () => new Date("2026-09-04T12:00:00Z"),
      timeZone: "UTC",
      fetch: async (request) =>
        Response.json({
          data: [
            {
              date_time: new URL(request.url).searchParams.get("from_date"),
              summary: JSON.stringify({ tz: "7200" }),
              data_hr: Buffer.from(bytes).toString("base64"),
            },
          ],
        }),
    },
  );
  const batch = (await source.fetch({ cursors: [] })[Symbol.asyncIterator]().next()).value;
  expect(batch.metrics.filter((m: { metricKey: string }) => m.metricKey === "heart_rate")).toEqual([
    expect.objectContaining({
      observedAt: "2026-08-05T22:00:00.000Z",
      value: { state: "observed", value: 70 },
    }),
    expect.objectContaining({
      observedAt: "2026-08-05T22:02:00.000Z",
      value: { state: "observed", value: 80 },
    }),
  ]);
});
