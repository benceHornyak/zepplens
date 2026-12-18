import { describe, expect, test } from "bun:test";
import { extractZeppCredentialFromHar, HarCredentialError } from "./har-credentials";

function har(url: string, token = "fixture-app-token") {
  return {
    log: {
      entries: [
        {
          request: {
            headers: [{ name: "apptoken", value: token }],
            method: "GET",
            url,
          },
          response: { status: 200 },
        },
      ],
    },
  };
}

describe("extractZeppCredentialFromHar", () => {
  test("extracts one verified-shape credential from an allowed API request", () => {
    expect(
      extractZeppCredentialFromHar(
        har("https://api-mifit-us3.zepp.com/users/account_42/heartRate?startTime=1"),
      ),
    ).toEqual({
      accountId: "account_42",
      accessToken: "fixture-app-token",
      regionOrigin: "https://api-mifit-us3.zepp.com",
    });
  });

  test("accepts userid query metadata on another allowed request", () => {
    expect(
      extractZeppCredentialFromHar(
        har("https://api-mifit-cn2.huami.com/v1/data/band_data.json?userid=12345"),
      ).accountId,
    ).toBe("12345");
  });

  test("tells the user how to record a usable HAR", () => {
    for (const value of [{}, { log: { entries: [] } }, "not a har"]) {
      expect(() => extractZeppCredentialFromHar(value)).toThrow(
        /no recorded requests\. If you're already signed in, open Developer Tools → Network, turn on Preserve log, reload the Zepp page/,
      );
    }
    expect(() =>
      extractZeppCredentialFromHar(har("https://watchface.zepp.com/", "fixture-app-token")),
    ).toThrow(/while signed in\. If you're already signed in, .*reload the Zepp page/);
  });

  test("ignores attacker-controlled lookalike hosts", () => {
    expect(() =>
      extractZeppCredentialFromHar(
        har("https://api-mifit-us3.zepp.com.evil.example/users/account_42/heartRate"),
      ),
    ).toThrow("No usable Zepp API credential was found");
  });

  test("rejects conflicting credentials without including either token", () => {
    const fixture = har("https://api-mifit-us3.zepp.com/users/account_42/heartRate", "token-one");
    fixture.log.entries.push(
      ...har("https://api-mifit-de.zepp.com/users/account_42/heartRate", "token-two").log.entries,
    );

    try {
      extractZeppCredentialFromHar(fixture);
      throw new Error("expected conflict");
    } catch (error) {
      expect(error).toBeInstanceOf(HarCredentialError);
      expect((error as HarCredentialError).code).toBe("conflicting_credentials");
      expect((error as Error).message).not.toContain("token-one");
      expect((error as Error).message).not.toContain("token-two");
    }
  });

  test("rejects tokens containing header control characters", () => {
    expect(() =>
      extractZeppCredentialFromHar(
        har("https://api-mifit-us3.zepp.com/users/account_42/heartRate", "bad\r\ntoken"),
      ),
    ).toThrow("No usable Zepp API credential was found");
  });
});
