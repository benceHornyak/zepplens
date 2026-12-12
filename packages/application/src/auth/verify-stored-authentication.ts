import {
  AuthenticationError,
  type AuthMetadata,
  type AuthMetadataStore,
  type CredentialProbe,
  type CredentialSecretStore,
} from "./complete-authentication";

interface VerifyStoredAuthenticationOptions {
  metadata: AuthMetadataStore;
  probe: CredentialProbe;
  secrets: CredentialSecretStore;
}

export class VerifyStoredAuthentication {
  readonly #metadata: AuthMetadataStore;
  readonly #probe: CredentialProbe;
  readonly #secrets: CredentialSecretStore;

  constructor(options: VerifyStoredAuthenticationOptions) {
    this.#metadata = options.metadata;
    this.#probe = options.probe;
    this.#secrets = options.secrets;
  }

  async execute(signal = new AbortController().signal): Promise<AuthMetadata> {
    const metadata = await this.#metadata.load();
    const accessToken = metadata && (await this.#secrets.load());
    if (!metadata || !accessToken) {
      throw new AuthenticationError("not_authenticated", "No stored Zepp authentication exists");
    }

    await this.#probe.verify(
      {
        accessToken,
        accountId: metadata.accountId,
        regionOrigin: metadata.regionOrigin,
      },
      signal,
    );
    return metadata;
  }
}
