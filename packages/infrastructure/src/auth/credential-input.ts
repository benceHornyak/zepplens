import { AuthenticationError, type CredentialCandidate } from "@zepplens/application";
import { isValidZeppAccountId, isValidZeppToken } from "./credential-validation";
import { validateRegionOrigin } from "./zepp-auth-probe";

export function parseZeppCredential(input: string): CredentialCandidate {
  // JSON parser diagnostics can include fragments of the secret.
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch {
    value = null;
  }
  if (
    value &&
    typeof value === "object" &&
    Object.keys(value).sort().join(",") === "accessToken,accountId,regionOrigin"
  ) {
    const { accountId, accessToken, regionOrigin } = value as Record<string, unknown>;
    if (
      typeof accountId === "string" &&
      isValidZeppAccountId(accountId) &&
      typeof accessToken === "string" &&
      isValidZeppToken(accessToken) &&
      accessToken.trim() === accessToken &&
      typeof regionOrigin === "string"
    ) {
      return { accountId, accessToken, regionOrigin: validateRegionOrigin(regionOrigin) };
    }
  }
  throw new AuthenticationError(
    "credentials_rejected",
    "Expected a Zepp credential object with accountId, accessToken and regionOrigin.",
  );
}
