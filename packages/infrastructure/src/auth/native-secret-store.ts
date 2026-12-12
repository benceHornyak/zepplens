import type { CredentialSecretStore } from "@zepplens/application";
import { BunSecretStore } from "./bun-secret-store";
import { MacOsKeychainSecretStore } from "./macos-keychain-secret-store";

interface NativeSecretStoreOptions {
  bunSecrets?: CredentialSecretStore;
  keychain?: CredentialSecretStore;
  platform?: NodeJS.Platform;
}

export function createNativeSecretStore(
  options: NativeSecretStoreOptions = {},
): CredentialSecretStore {
  const platform = options.platform ?? process.platform;
  if (platform === "darwin") return options.keychain ?? new MacOsKeychainSecretStore();
  return options.bunSecrets ?? new BunSecretStore();
}
