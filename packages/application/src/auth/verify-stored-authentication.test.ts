import { describe, expect, test } from "bun:test";
import type { AuthMetadataStore, CredentialSecretStore } from "./complete-authentication";
import { AuthenticationError } from "./complete-authentication";
import { VerifyStoredAuthentication } from "./verify-stored-authentication";

const metadata = {
  accountId: "account_42",
  regionOrigin: "https://api-mifit-us3.zepp.com",
  verifiedAt: "2026-09-01T12:00:00.000Z",
};

describe("VerifyStoredAuthentication", () => {
  test("reloads metadata and secret before probing", async () => {
    const calls: string[] = [];
    const verify = new VerifyStoredAuthentication({
      metadata: metadataStore(async () => {
        calls.push("metadata.load");
        return metadata;
      }),
      probe: {
        verify: async (candidate) => {
          calls.push("probe");
          expect(candidate).toEqual({
            accessToken: "stored-secret",
            accountId: metadata.accountId,
            regionOrigin: metadata.regionOrigin,
          });
        },
      },
      secrets: secretStore(async () => {
        calls.push("secret.load");
        return "stored-secret";
      }),
    });

    await expect(verify.execute()).resolves.toEqual(metadata);
    expect(calls).toEqual(["metadata.load", "secret.load", "probe"]);
  });

  test("fails safely when either stored part is missing", async () => {
    for (const [storedMetadata, storedSecret] of [
      [null, "stored-secret"],
      [metadata, null],
    ] as const) {
      const verify = new VerifyStoredAuthentication({
        metadata: metadataStore(async () => storedMetadata),
        probe: { verify: async () => undefined },
        secrets: secretStore(async () => storedSecret),
      });

      try {
        await verify.execute();
        throw new Error("expected missing authentication");
      } catch (error) {
        expect(error).toBeInstanceOf(AuthenticationError);
        expect((error as AuthenticationError).code).toBe("not_authenticated");
        expect((error as Error).message).not.toContain("stored-secret");
      }
    }
  });
});

function metadataStore(load: AuthMetadataStore["load"]): AuthMetadataStore {
  return { delete: async () => undefined, load, save: async () => undefined };
}

function secretStore(load: CredentialSecretStore["load"]): CredentialSecretStore {
  return { delete: async () => undefined, load, save: async () => undefined };
}
