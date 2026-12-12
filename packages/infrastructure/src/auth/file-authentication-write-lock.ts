import type { AuthenticationWriteLock } from "@zepplens/application";
import { FileExclusiveLock } from "../file-exclusive-lock";

export class AuthenticationLockError extends Error {
  constructor(message = "Another authentication update is already in progress") {
    super(message);
    this.name = "AuthenticationLockError";
  }
}

export class FileAuthenticationWriteLock implements AuthenticationWriteLock {
  readonly #lock: FileExclusiveLock;

  constructor(path: string) {
    if (!path) throw new Error("Authentication lock path is required");
    this.#lock = new FileExclusiveLock(path, () => new AuthenticationLockError());
  }

  async runExclusive<Result>(operation: () => Promise<Result>): Promise<Result> {
    return this.#lock.runExclusive(operation);
  }
}
