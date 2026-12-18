import type { CredentialCandidate } from "@zepplens/application";
import { isValidZeppAccountId, isValidZeppToken } from "./credential-validation";
import { validateRegionOrigin } from "./zepp-auth-probe";

export type HarCredentialErrorCode = "conflicting_credentials" | "credential_not_found";

export class HarCredentialError extends Error {
  constructor(
    readonly code: HarCredentialErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "HarCredentialError";
  }
}

const recordAgain =
  "If you're already signed in, open Developer Tools → Network, turn on Preserve log, reload the Zepp page, then export the HAR again.";

interface HarHeader {
  name?: unknown;
  value?: unknown;
}

interface HarEntry {
  request?: {
    headers?: unknown;
    url?: unknown;
  };
  response?: {
    status?: unknown;
  };
}

export function extractZeppCredentialFromHar(value: unknown): CredentialCandidate {
  const entries = readEntries(value);
  if (entries.length === 0) {
    throw new HarCredentialError(
      "credential_not_found",
      `The HAR file contains no recorded requests. ${recordAgain}`,
    );
  }
  const candidates = entries.flatMap(candidateFromEntry);
  const unique = new Map(
    candidates.map((candidate) => [
      `${candidate.accountId}\u0000${candidate.regionOrigin}\u0000${candidate.accessToken}`,
      candidate,
    ]),
  );

  if (unique.size === 0) {
    throw new HarCredentialError(
      "credential_not_found",
      `No usable Zepp API credential was found in the HAR file. Make sure you exported it from the Zepp tab while signed in. ${recordAgain}`,
    );
  }
  if (unique.size > 1) {
    throw new HarCredentialError(
      "conflicting_credentials",
      "The HAR contains conflicting Zepp credentials from more than one session or account. Sign in with one account and record a new HAR.",
    );
  }
  return [...unique.values()][0] as CredentialCandidate;
}

function readEntries(value: unknown): HarEntry[] {
  if (!isRecord(value) || !isRecord(value.log) || !Array.isArray(value.log.entries)) return [];
  return value.log.entries.filter(isRecord) as HarEntry[];
}

function candidateFromEntry(entry: HarEntry): CredentialCandidate[] {
  if (
    !isRecord(entry.request) ||
    typeof entry.request.url !== "string" ||
    !isRecord(entry.response) ||
    typeof entry.response.status !== "number" ||
    entry.response.status < 200 ||
    entry.response.status >= 300
  ) {
    return [];
  }

  let url: URL;
  let regionOrigin: string;
  try {
    url = new URL(entry.request.url);
    regionOrigin = validateRegionOrigin(url.origin);
  } catch {
    return [];
  }

  const accountId = accountIdFromUrl(url);
  const accessToken = headerValue(entry.request.headers, "apptoken");
  if (
    !accountId ||
    !accessToken ||
    !isValidZeppAccountId(accountId) ||
    !isValidZeppToken(accessToken)
  )
    return [];

  return [{ accessToken, accountId, regionOrigin }];
}

function accountIdFromUrl(url: URL): string | null {
  const pathMatch = url.pathname.match(/^\/users\/([^/]+)\//);
  const raw = pathMatch?.[1] ?? url.searchParams.get("userid");
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function headerValue(value: unknown, expectedName: string): string | null {
  if (!Array.isArray(value)) return null;
  for (const header of value) {
    if (!isRecord(header)) continue;
    const typed = header as HarHeader;
    if (
      typeof typed.name === "string" &&
      typed.name.toLowerCase() === expectedName &&
      typeof typed.value === "string"
    ) {
      return typed.value;
    }
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
