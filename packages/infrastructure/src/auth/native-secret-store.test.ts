import { describe, expect, test } from "bun:test";
import type { CredentialSecretStore } from "@zepplens/application";
import { createNativeSecretStore } from "./native-secret-store";

const store = (value: string): CredentialSecretStore => ({
  delete: async () => {},
  load: async () => value,
  save: async () => {},
});

describe("createNativeSecretStore", () => {
  test("uses the compiled-safe Keychain adapter on macOS and Bun Secrets elsewhere", async () => {
    const keychain = store("keychain");
    const bunSecrets = store("bun-secrets");

    expect(await createNativeSecretStore({ bunSecrets, keychain, platform: "darwin" }).load()).toBe(
      "keychain",
    );
    expect(await createNativeSecretStore({ bunSecrets, keychain, platform: "linux" }).load()).toBe(
      "bun-secrets",
    );
    expect(await createNativeSecretStore({ bunSecrets, keychain, platform: "win32" }).load()).toBe(
      "bun-secrets",
    );
  });
});
