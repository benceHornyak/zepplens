export type LoginAttemptErrorCode =
  | "cancelled"
  | "expired"
  | "invalid_state"
  | "invalid_timeout"
  | "replayed";

export class LoginAttemptError extends Error {
  constructor(
    readonly code: LoginAttemptErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "LoginAttemptError";
  }
}

export interface LoginAttempt {
  state: string;
  expiresAt: number;
}

interface LoginAttemptRegistryOptions {
  createState: () => string;
  now: () => number;
}

type StoredAttempt = LoginAttempt & { status: "cancelled" | "pending" | "used" };

export class LoginAttemptRegistry {
  readonly #attempts = new Map<string, StoredAttempt>();
  readonly #createState: () => string;
  readonly #now: () => number;

  constructor(options: LoginAttemptRegistryOptions) {
    this.#createState = options.createState;
    this.#now = options.now;
  }

  begin(timeoutMs: number): LoginAttempt {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 15 * 60_000) {
      throw new LoginAttemptError(
        "invalid_timeout",
        "Login timeout must be between 1 second and 15 minutes",
      );
    }

    const state = this.#createState();
    if (!state || this.#attempts.has(state)) {
      throw new LoginAttemptError("invalid_state", "Could not create a unique login state");
    }

    const attempt: StoredAttempt = {
      expiresAt: this.#now() + timeoutMs,
      state,
      status: "pending",
    };
    this.#attempts.set(state, attempt);
    return { expiresAt: attempt.expiresAt, state: attempt.state };
  }

  consume(state: string): LoginAttempt {
    const attempt = this.#attempts.get(state);
    if (!attempt) throw new LoginAttemptError("invalid_state", "Login state is invalid");
    if (attempt.status === "used") {
      throw new LoginAttemptError("replayed", "Login attempt was already used");
    }
    if (attempt.status === "cancelled") {
      throw new LoginAttemptError("cancelled", "Login attempt was cancelled");
    }
    if (this.#now() >= attempt.expiresAt) {
      throw new LoginAttemptError("expired", "Login attempt expired");
    }

    attempt.status = "used";
    return { expiresAt: attempt.expiresAt, state: attempt.state };
  }

  cancel(state: string): void {
    const attempt = this.#attempts.get(state);
    if (attempt?.status !== "pending") return;
    attempt.status = "cancelled";
  }
}
