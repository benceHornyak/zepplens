import { FileExclusiveLock } from "../file-exclusive-lock";

export class DatabaseLockError extends Error {
  constructor(message = "Another database write is already in progress") {
    super(message);
    this.name = "DatabaseLockError";
  }
}

export class FileDatabaseWriteLock {
  readonly #lock: FileExclusiveLock;

  constructor(path: string) {
    if (!path) throw new Error("Database lock path is required");
    this.#lock = new FileExclusiveLock(path, () => new DatabaseLockError());
  }

  async runExclusive<Result>(operation: () => Promise<Result>): Promise<Result> {
    return this.#lock.runExclusive(operation);
  }
}
