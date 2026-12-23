import { describe, expect, test } from "bun:test";
import { validateRegionOrigin, ZeppAuthProbe, ZeppProbeError } from "./zepp-auth-probe";

const credential = {
  accountId: "account_42",
  accessToken: "fixture-app-token",
  regionOrigin: "https://api-mifit-us3.zepp.com",
};

describe("validateRegionOrigin", () => {
  test("accepts only exact HTTPS Zepp API origins", () => {
    expect(validateRegionOrigin("https://api-mifit-us3.zepp.com")).toBe(
      "https://api-mifit-us3.zepp.com",
    );
    expect(validateRegionOrigin("api-mifit-cn.huami.com")).toBe("https://api-mifit-cn.huami.com");

    for (const value of [
      "http://api-mifit-us3.zepp.com",
      "https://api-mifit-us3.zepp.com:443",
      "https://api-mifit-us3.zepp.com/path",
      "https://api-mifit-us3.zepp.com.evil.example",
      "https://user:pass@api-mifit-us3.zepp.com",
    ]) {
      expect(() => validateRegionOrigin(value)).toThrow(ZeppProbeError);
    }
  });
});

describe("ZeppAuthProbe", () => {
  test("sends one bounded, non-redirecting heart-rate request", async () => {
    const calls: Array<{ input: string; init: RequestInit }> = [];
    const probe = new ZeppAuthProbe({
      fetch: async (input, init) => {
        calls.push({ input, init });
        return Response.json({ data: [] });
      },
      now: () => new Date("2026-09-01T12:00:00.000Z"),
      userAgent: "zepplens/0.1.1",
    });

    await probe.verify(credential);

    expect(calls).toHaveLength(1);
    const call = calls[0];
    const url = new URL(call?.input ?? "");
    expect(url.origin + url.pathname).toBe(
      "https://api-mifit-us3.zepp.com/users/account_42/heartRate",
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      endTime: "1788264000",
      limit: "1",
      startTime: "1788260400",
      type: "2",
    });
    expect(call?.init.redirect).toBe("manual");
    const headers = new Headers(call?.init.headers);
    expect(headers.get("apptoken")).toBe("fixture-app-token");
    expect(headers.get("user-agent")).toBe("zepplens/0.1.1");
  });

  test("classifies rejection, redirects, and service failures without leaking credentials", async () => {
    for (const [status, code] of [
      [401, "credentials_rejected"],
      [302, "unexpected_redirect"],
      [503, "service_unavailable"],
    ] as const) {
      const probe = new ZeppAuthProbe({
        fetch: async () => new Response("fixture body", { status }),
        now: () => new Date(0),
        userAgent: "zepplens/0.1.1",
      });
      try {
        await probe.verify(credential);
        throw new Error("expected probe failure");
      } catch (error) {
        expect(error).toBeInstanceOf(ZeppProbeError);
        expect((error as ZeppProbeError).code).toBe(code);
        expect((error as Error).message).not.toContain(credential.accessToken);
        expect((error as Error).message).not.toContain("fixture body");
      }
    }
  });

  test("rejects invalid account identifiers before making a request", async () => {
    let called = false;
    const probe = new ZeppAuthProbe({
      fetch: async () => {
        called = true;
        return Response.json({});
      },
      now: () => new Date(0),
      userAgent: "zepplens/0.1.1",
    });

    await expect(probe.verify({ ...credential, accountId: "../other" })).rejects.toThrow(
      "Invalid Zepp account identifier",
    );
    expect(called).toBe(false);
  });

  test("settles after cancellation even when the fetch implementation ignores its signal", async () => {
    const controller = new AbortController();
    const probe = new ZeppAuthProbe({
      fetch: () => new Promise<Response>(() => {}),
      now: () => new Date(0),
      userAgent: "zepplens/0.1.1",
    });
    const result = probe.verify(credential, controller.signal).then(
      () => "success",
      (error: unknown) => (error instanceof ZeppProbeError ? error.code : "unexpected"),
    );

    controller.abort();

    expect(await Promise.race([result, Bun.sleep(25).then(() => "hung")])).toBe("request_failed");
  });
});
