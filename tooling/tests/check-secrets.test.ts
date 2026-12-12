import { describe, expect, test } from "bun:test";
import { findSecretLikeContent } from "../check-secrets";

describe("secret scanner", () => {
  test("rejects credential-shaped values without flagging documentation words", () => {
    expect(
      findSecretLikeContent([
        { path: "README.md", source: "Never log tokens, cookies, or authorization values." },
        {
          path: "fixture.json",
          source: '{"access_token":"' + 'sensitive-value-123456789"}',
        },
        {
          path: "request.txt",
          source: "Authorization: Bearer " + "abcdefghijklmnopqrstuvwxyz",
        },
      ]),
    ).toEqual(["fixture.json: credential-shaped assignment", "request.txt: bearer credential"]);
  });
});
