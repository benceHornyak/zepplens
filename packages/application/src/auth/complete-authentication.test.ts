import { describe, expect, test } from "bun:test";
import {
  AuthenticationError,
  type AuthMetadataStore,
  CompleteAuthentication,
  type CredentialProbe,
  type CredentialSecretStore,
} from "./complete-authentication";

const candidate = {
  accountId: "account-42",
  accessToken: "fixture-secret-token",
  regionOrigin: "https://api-mifit-us3.zepp.com",
};

describe("CompleteAuthentication", () => {
  test("verifies before saving the secret and metadata", async () => {
    const calls: string[] = [];
    const probe: CredentialProbe = {
      verify: async () => {
        calls.push("probe");
      },
    };
    const secrets: CredentialSecretStore = {
      delete: async () => {
        calls.push("secret.delete");
      },
      load: async () => null,
      save: async () => {
        calls.push("secret.save");
      },
    };
    const metadata: AuthMetadataStore = {
      delete: async () => undefined,
      load: async () => null,
      save: async () => {
        calls.push("metadata.save");
      },
    };
    const complete = new CompleteAuthentication({
      lock: immediateLock(),
      metadata,
      now: () => new Date("2026-09-01T10:00:00.000Z"),
      probe,
      secrets,
    });

    await expect(complete.execute(candidate)).resolves.toEqual({
      accountId: "account-42",
      regionOrigin: "https://api-mifit-us3.zepp.com",
      verifiedAt: "2026-09-01T10:00:00.000Z",
    });
    expect(calls).toEqual(["probe", "secret.save", "metadata.save"]);
  });

  test("does not persist rejected credentials or leak the token", async () => {
    let saved = false;
    const complete = new CompleteAuthentication({
      lock: immediateLock(),
      metadata: metadataStore(),
      now: () => new Date(0),
      probe: {
        verify: async () => {
          throw new Error(`rejected ${candidate.accessToken}`);
        },
      },
      secrets: {
        delete: async () => undefined,
        load: async () => null,
        save: async () => {
          saved = true;
        },
      },
    });

    try {
      await complete.execute(candidate);
      throw new Error("expected verification failure");
    } catch (error) {
      expect(error).toBeInstanceOf(AuthenticationError);
      expect((error as AuthenticationError).code).toBe("verification_failed");
      expect((error as Error).message).not.toContain(candidate.accessToken);
      expect(saved).toBe(false);
    }
  });

  test("does not persist after cancellation wins during verification", async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    let saved = false;
    const complete = new CompleteAuthentication({
      lock: immediateLock(),
      metadata: metadataStore(),
      now: () => new Date(0),
      probe: {
        verify: async (_candidate, signal) => {
          expect(signal).toBe(controller.signal);
          started.resolve();
          await finish.promise;
        },
      },
      secrets: {
        delete: async () => undefined,
        load: async () => null,
        save: async () => {
          saved = true;
        },
      },
    });

    const pending = complete.execute(candidate, controller.signal);
    await started.promise;
    controller.abort();
    finish.resolve();

    await expect(pending).rejects.toThrow("Authentication was cancelled");
    expect(saved).toBe(false);
  });

  test("removes the saved secret if metadata persistence fails", async () => {
    const calls: string[] = [];
    const complete = new CompleteAuthentication({
      lock: immediateLock(),
      metadata: {
        delete: async () => undefined,
        load: async () => null,
        save: async () => {
          calls.push("metadata.save");
          throw new Error("disk unavailable");
        },
      },
      now: () => new Date(0),
      probe: { verify: async () => undefined },
      secrets: {
        delete: async () => {
          calls.push("secret.delete");
        },
        load: async () => null,
        save: async () => {
          calls.push("secret.save");
        },
      },
    });

    await expect(complete.execute(candidate)).rejects.toThrow(
      "Authentication metadata could not be saved",
    );
    expect(calls).toEqual(["secret.save", "metadata.save", "secret.delete"]);
  });

  test("restores a previous login when replacement persistence fails", async () => {
    const previousMetadata = {
      accountId: "previous-account",
      regionOrigin: "https://api-mifit-us3.zepp.com",
      verifiedAt: "2026-08-31T10:00:00.000Z",
    };
    let storedSecret: string | null = "previous-token";
    let storedMetadata = previousMetadata;
    const complete = new CompleteAuthentication({
      lock: immediateLock(),
      metadata: {
        delete: async () => {
          throw new Error("metadata must be restored, not deleted");
        },
        load: async () => storedMetadata,
        save: async (value) => {
          if (value.accountId === candidate.accountId) throw new Error("disk unavailable");
          storedMetadata = value;
        },
      },
      now: () => new Date(0),
      probe: { verify: async () => undefined },
      secrets: {
        delete: async () => {
          storedSecret = null;
        },
        load: async () => storedSecret,
        save: async (value) => {
          storedSecret = value;
        },
      },
    });

    await expect(complete.execute(candidate)).rejects.toThrow(
      "Authentication metadata could not be saved",
    );
    expect(storedSecret).toBe("previous-token");
    expect(storedMetadata).toEqual(previousMetadata);
  });

  test("rolls back both stores when cancellation wins during metadata persistence", async () => {
    const controller = new AbortController();
    const previousMetadata = {
      accountId: "previous-account",
      regionOrigin: "https://api-mifit-us3.zepp.com",
      verifiedAt: "2026-08-31T10:00:00.000Z",
    };
    let storedSecret: string | null = "previous-token";
    let storedMetadata = previousMetadata;
    const complete = new CompleteAuthentication({
      lock: immediateLock(),
      metadata: {
        delete: async () => undefined,
        load: async () => storedMetadata,
        save: async (value) => {
          storedMetadata = value;
          if (value.accountId === candidate.accountId) controller.abort();
        },
      },
      now: () => new Date(0),
      probe: { verify: async () => undefined },
      secrets: {
        delete: async () => {
          storedSecret = null;
        },
        load: async () => storedSecret,
        save: async (value) => {
          storedSecret = value;
        },
      },
    });

    await expect(complete.execute(candidate, controller.signal)).rejects.toThrow(
      "Authentication was cancelled",
    );
    expect(storedSecret).toBe("previous-token");
    expect(storedMetadata).toEqual(previousMetadata);
  });
});

function metadataStore(): AuthMetadataStore {
  return {
    delete: async () => undefined,
    load: async () => null,
    save: async () => undefined,
  };
}

function immediateLock() {
  return {
    runExclusive: async <Result>(operation: () => Promise<Result>) => operation(),
  };
}
