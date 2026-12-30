export type ZeppSyncErrorCode = "response_too_large";

export class ZeppSyncError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: ZeppSyncErrorCode,
  ) {
    super(message);
    this.name = "ZeppSyncError";
  }
}

/**
 * Zepp asked ZeppLens to back off (HTTP 429, or 503 with `Retry-After`) for longer than a sync
 * waits on its own. `retryAt` is when Zepp said a retry is welcome, when it said so.
 */
export class ZeppRetryLaterError extends ZeppSyncError {
  constructor(
    message: string,
    status: number,
    readonly retryAt: Date | undefined,
  ) {
    super(message, status);
    this.name = "ZeppRetryLaterError";
  }
}
