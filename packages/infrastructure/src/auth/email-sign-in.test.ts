import { expect, test } from "bun:test";
import { signInWithEmail } from "./email-sign-in";

const input = ["user@example.invalid", "synthetic-password", new AbortController().signal] as const;
const session = { userId: "fixture", appToken: "fixture-session", loginToken: "discard" };

test("only the regional session is handed to verification", async () => {
  const replies = [
    new Response(null, {
      status: 302,
      headers: { location: "https://example.invalid/?access=fixture&country_code=US" },
    }),
    Response.json({
      token_info: {
        user_id: session.userId,
        app_token: session.appToken,
        login_token: session.loginToken,
      },
    }),
  ];
  const result = await signInWithEmail(...input, undefined, async () => {
    const reply = replies.shift();
    if (!reply) throw new Error("Unexpected request");
    return reply;
  });
  expect(replies).toHaveLength(0);
  expect(result).toEqual({
    accountId: "fixture",
    accessToken: "fixture-session",
    regionOrigin: "https://api-mifit-us2.zepp.com",
  });
});

test("the bundled client reaches the offline transport once and respects rate limits", async () => {
  let requests = 0;
  await expect(
    signInWithEmail(...input, undefined, async (_, init) => {
      requests++;
      expect(init.redirect).toBe("manual");
      return new Response("private response", { status: 429 });
    }),
  ).rejects.toThrow("Zepp limited sign-in attempts");
  expect(requests).toBe(1);
});

test("rejects unexpected destinations before transport and hides client errors", async () => {
  let sent = false;
  await expect(
    signInWithEmail(
      ...input,
      async (_, __, request) => {
        if (request) await request("https://example.invalid", { method: "POST" });
        return session;
      },
      async () => {
        sent = true;
        return new Response();
      },
    ),
  ).rejects.toThrow("could not be completed");
  expect(sent).toBe(false);
  await expect(
    signInWithEmail(...input, async () => {
      throw new Error(input[1]);
    }),
  ).rejects.toThrow("could not be completed");
  await expect(
    signInWithEmail(...input, async () => ({ ...session, appToken: "\n" })),
  ).rejects.toThrow("could not be completed");
});

test("cancellation prevents sign-in", async () => {
  let called = false;
  await expect(
    signInWithEmail(input[0], input[1], AbortSignal.abort(), async () => {
      called = true;
      return session;
    }),
  ).rejects.toThrow("cancelled");
  expect(called).toBe(false);
});
