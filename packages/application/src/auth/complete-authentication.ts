export interface CredentialCandidate {
  accountId: string;
  accessToken: string;
  regionOrigin: string;
}

export interface AuthMetadata {
  accountId: string;
  regionOrigin: string;
  verifiedAt: string;
}

export interface CredentialProbe {
  verify(candidate: CredentialCandidate, signal: AbortSignal): Promise<void>;
}

export interface CredentialSecretStore {
  delete(): Promise<void>;
  load(): Promise<string | null>;
  save(secret: string): Promise<void>;
}

export interface AuthMetadataStore {
  delete(): Promise<void>;
  load(): Promise<AuthMetadata | null>;
  save(metadata: AuthMetadata): Promise<void>;
}

export interface AuthenticationWriteLock {
  runExclusive<Result>(operation: () => Promise<Result>): Promise<Result>;
}

export type AuthenticationErrorCode =
  | "cancelled"
  | "credential_save_failed"
  | "credentials_rejected"
  | "metadata_save_failed"
  | "not_authenticated"
  | "rollback_failed"
  | "service_unavailable"
  | "verification_failed";

export class AuthenticationError<Code extends string = AuthenticationErrorCode> extends Error {
  constructor(
    readonly code: Code,
    message: string,
  ) {
    super(message);
    this.name = "AuthenticationError";
  }
}

export class CredentialProbeError<
  Code extends string = AuthenticationErrorCode,
> extends AuthenticationError<Code> {}

interface CompleteAuthenticationOptions {
  lock: AuthenticationWriteLock;
  metadata: AuthMetadataStore;
  now: () => Date;
  probe: CredentialProbe;
  secrets: CredentialSecretStore;
}

export class CompleteAuthentication {
  readonly #lock: AuthenticationWriteLock;
  readonly #metadata: AuthMetadataStore;
  readonly #now: () => Date;
  readonly #probe: CredentialProbe;
  readonly #secrets: CredentialSecretStore;

  constructor(options: CompleteAuthenticationOptions) {
    this.#lock = options.lock;
    this.#metadata = options.metadata;
    this.#now = options.now;
    this.#probe = options.probe;
    this.#secrets = options.secrets;
  }

  async execute(
    candidate: CredentialCandidate,
    signal = new AbortController().signal,
  ): Promise<AuthMetadata> {
    throwIfCancelled(signal);
    try {
      await this.#probe.verify(candidate, signal);
    } catch (error) {
      if (signal.aborted) throw cancelledError();
      if (error instanceof CredentialProbeError) throw error;
      throw new AuthenticationError(
        "verification_failed",
        "Zepp credentials could not be verified",
      );
    }
    throwIfCancelled(signal);

    const metadata: AuthMetadata = {
      accountId: candidate.accountId,
      regionOrigin: candidate.regionOrigin,
      verifiedAt: this.#now().toISOString(),
    };

    return this.#lock.runExclusive(async () => {
      throwIfCancelled(signal);
      const previousSecret = await this.#secrets.load();
      const previousMetadata = await this.#metadata.load();
      let persistenceStage: "credential" | "metadata" = "credential";
      try {
        throwIfCancelled(signal);
        await this.#secrets.save(candidate.accessToken);
        persistenceStage = "metadata";
        throwIfCancelled(signal);
        await this.#metadata.save(metadata);
        throwIfCancelled(signal);
      } catch {
        await restorePreviousAuthentication(
          this.#secrets,
          this.#metadata,
          previousSecret,
          previousMetadata,
        );
        if (signal.aborted) throw cancelledError();
        if (persistenceStage === "credential") {
          throw new AuthenticationError(
            "credential_save_failed",
            "Authentication credential could not be saved",
          );
        }
        throw new AuthenticationError(
          "metadata_save_failed",
          "Authentication metadata could not be saved",
        );
      }

      return metadata;
    });
  }
}

function throwIfCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw cancelledError();
}

function cancelledError(): AuthenticationError<"cancelled"> {
  return new AuthenticationError("cancelled", "Authentication was cancelled");
}

async function restorePreviousAuthentication(
  secrets: CredentialSecretStore,
  metadataStore: AuthMetadataStore,
  previousSecret: string | null,
  previousMetadata: AuthMetadata | null,
): Promise<void> {
  const results = await Promise.allSettled([
    previousSecret === null ? secrets.delete() : secrets.save(previousSecret),
    previousMetadata === null ? metadataStore.delete() : metadataStore.save(previousMetadata),
  ]);
  if (results.some((result) => result.status === "rejected")) {
    throw new AuthenticationError(
      "rollback_failed",
      "Previous authentication could not be restored",
    );
  }
}
