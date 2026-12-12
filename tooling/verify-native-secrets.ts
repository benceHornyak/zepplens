import { randomUUID } from "node:crypto";
import type { CredentialSecretStore } from "../packages/application/src/auth/complete-authentication";
import {
  BunSecretStore,
  type BunSecretsApi,
  MacOsKeychainSecretStore,
  type NativeCredentialProcess,
  runNativeCredentialProcess,
} from "../packages/infrastructure/src/auth";

const testName = `zepplens-verification-${randomUUID().replaceAll("-", "")}`;
const testSecret = randomUUID().repeat(8);
const store = nativeVerificationStore();

try {
  await store.save(testSecret);
  if ((await store.load()) !== testSecret) throw new Error("Credential readback did not match");
  await store.delete();
  if ((await store.load()) !== null) throw new Error("Credential remained after deletion");
  console.log(
    JSON.stringify({
      bun: Bun.version,
      platform: process.platform,
      provider: process.platform === "darwin" ? "Keychain" : "OS credential store",
      result: "pass",
    }),
  );
} finally {
  await store.delete().catch(() => undefined);
}

function nativeVerificationStore(): CredentialSecretStore {
  if (process.platform === "darwin") {
    return new MacOsKeychainSecretStore((invocation) =>
      runNativeCredentialProcess(remapMacOsAccount(invocation)),
    );
  }
  const api: BunSecretsApi = {
    delete: (options) => Bun.secrets.delete({ ...options, name: testName }),
    get: (options) => Bun.secrets.get({ ...options, name: testName }),
    set: (options) => Bun.secrets.set({ ...options, name: testName }),
  };
  return new BunSecretStore(api);
}

function remapMacOsAccount(invocation: NativeCredentialProcess): NativeCredentialProcess {
  return {
    ...invocation,
    args: invocation.args.map((argument) => argument.replaceAll("zepp-access-token", testName)),
  };
}
