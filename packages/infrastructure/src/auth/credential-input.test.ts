import { expect, test } from "bun:test";
import { AuthenticationError } from "@zepplens/application";
import { parseZeppCredential } from "./credential-input";

const fixture = {
  accountId: "fixture_7",
  accessToken: "fake-only",
  regionOrigin: "api-mifit-us3.zepp.com",
};

test("parses a single credential and normalizes its approved origin", () => {
  expect(parseZeppCredential(JSON.stringify(fixture))).toEqual({
    ...fixture,
    regionOrigin: "https://api-mifit-us3.zepp.com",
  });
});

test("rejects malformed or unsafe credentials without echoing input", () => {
  const invalid = [
    { accountId: "bad/id" },
    { accessToken: "" },
    { accessToken: "fixture\nheader" },
    { accessToken: "x".repeat(1281) },
    { regionOrigin: "https://example.org" },
    { regionOrigin: "http://api-mifit.zepp.com" },
    { extra: "unexpected" },
  ];
  for (const input of [
    "fake-only{",
    "null",
    "[]",
    "{}",
    ...invalid.map((change) => JSON.stringify({ ...fixture, ...change })),
  ]) {
    expect(() => parseZeppCredential(input)).toThrow(AuthenticationError);
    expect(() => parseZeppCredential(input)).not.toThrow(/fake-only|bad\/id|example\.org/);
  }
});
