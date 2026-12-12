import type { CredentialSecretStore } from "@zepplens/application";

export interface BunSecretsOptions {
  name: string;
  service: string;
}

export interface BunSecretsApi {
  delete(options: BunSecretsOptions): Promise<boolean>;
  get(options: BunSecretsOptions): Promise<string | null>;
  set(options: BunSecretsOptions & { value: string }): Promise<void>;
}

const credentialKey = {
  name: "zepp-access-token",
  service: "dev.zepplens.ZeppLens",
} as const;

export class BunSecretStore implements CredentialSecretStore {
  constructor(private readonly secrets: BunSecretsApi = Bun.secrets) {}

  async save(secret: string): Promise<void> {
    if (!secret.trim()) throw new Error("Credential is empty");
    await this.secrets.set({ ...credentialKey, value: secret });
  }

  load(): Promise<string | null> {
    return this.secrets.get(credentialKey);
  }

  async delete(): Promise<void> {
    await this.secrets.delete(credentialKey);
  }
}
