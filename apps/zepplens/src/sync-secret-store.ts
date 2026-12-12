import type { CredentialSecretStore } from "@zepplens/application";
import { createNativeSecretStore, EncryptedFileSecretStore } from "@zepplens/infrastructure";
import { readPipedPassphrase } from "./encrypted-store-options";

interface SyncSecretStoreOptions {
  encrypted: boolean;
  encryptedStorePath: string;
  interactive: boolean;
  nativeStore?: CredentialSecretStore;
  passphraseStream: ReadableStream<Uint8Array>;
}

export async function createSyncSecretStore(
  options: SyncSecretStoreOptions,
): Promise<CredentialSecretStore> {
  if (!options.encrypted) return options.nativeStore ?? createNativeSecretStore();
  return new EncryptedFileSecretStore(
    options.encryptedStorePath,
    await readPipedPassphrase(options.passphraseStream, options.interactive),
  );
}
