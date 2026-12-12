import { describe, expect, test } from "bun:test";
import { LoginAttemptError, LoginAttemptRegistry } from "./login-attempts";

describe("LoginAttemptRegistry", () => {
  test("accepts a matching state exactly once before expiry", () => {
    let now = 1_000;
    const attempts = new LoginAttemptRegistry({
      createState: () => "state-1",
      now: () => now,
    });

    const attempt = attempts.begin(60_000);
    expect(attempt).toEqual({ state: "state-1", expiresAt: 61_000 });
    expect(attempts.consume("state-1")).toEqual(attempt);

    now += 1;
    expect(() => attempts.consume("state-1")).toThrow(LoginAttemptError);
    expect(() => attempts.consume("state-1")).toThrow("Login attempt was already used");
  });

  test("rejects unknown state without revealing the expected value", () => {
    const attempts = new LoginAttemptRegistry({
      createState: () => "private-state",
      now: () => 1_000,
    });
    attempts.begin(60_000);

    try {
      attempts.consume("attacker-state");
      throw new Error("expected invalid state");
    } catch (error) {
      expect(error).toBeInstanceOf(LoginAttemptError);
      expect((error as LoginAttemptError).code).toBe("invalid_state");
      expect((error as Error).message).not.toContain("private-state");
    }
  });

  test("expires and cancels attempts", () => {
    let now = 10_000;
    let sequence = 0;
    const attempts = new LoginAttemptRegistry({
      createState: () => `state-${++sequence}`,
      now: () => now,
    });

    const expired = attempts.begin(5_000);
    now = expired.expiresAt;
    expect(() => attempts.consume(expired.state)).toThrow("Login attempt expired");

    const cancelled = attempts.begin(5_000);
    attempts.cancel(cancelled.state);
    expect(() => attempts.consume(cancelled.state)).toThrow("Login attempt was cancelled");
  });

  test("rejects unsafe timeout values", () => {
    const attempts = new LoginAttemptRegistry({
      createState: () => "state",
      now: () => 0,
    });

    expect(() => attempts.begin(0)).toThrow(
      "Login timeout must be between 1 second and 15 minutes",
    );
    expect(() => attempts.begin(15 * 60_000 + 1)).toThrow(
      "Login timeout must be between 1 second and 15 minutes",
    );
  });
});
