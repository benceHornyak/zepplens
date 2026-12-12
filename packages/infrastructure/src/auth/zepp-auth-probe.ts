import {
  type CredentialCandidate,
  type CredentialProbe,
  CredentialProbeError,
} from "@zepplens/application";
import { awaitWithAbort } from "../network/await-with-abort";
import { containsHeaderControlCharacter, isValidZeppAccountId } from "./credential-validation";

export type ZeppProbeErrorCode =
  | "credentials_rejected"
  | "invalid_account"
  | "invalid_region"
  | "invalid_response"
  | "network_unavailable"
  | "request_failed"
  | "service_unavailable"
  | "unexpected_redirect";

export class ZeppProbeError extends CredentialProbeError<ZeppProbeErrorCode> {
  constructor(code: ZeppProbeErrorCode, message: string) {
    super(code, message);
    this.name = "ZeppProbeError";
  }
}

export type FetchFunction = (input: string, init: RequestInit) => Promise<Response>;

interface ZeppAuthProbeOptions {
  fetch?: FetchFunction;
  now: () => Date;
  userAgent: string;
}

const regionHostPattern = /^api-mifit(?:-[a-z0-9]+)?\.(?:zepp|huami)\.com$/;
export function validateRegionOrigin(value: string): string {
  const candidate = value.includes("://") ? value : `https://${value}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new ZeppProbeError("invalid_region", "Invalid Zepp region origin");
  }

  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    (candidate !== url.origin && candidate !== `${url.origin}/`) ||
    !regionHostPattern.test(url.hostname)
  ) {
    throw new ZeppProbeError("invalid_region", "Invalid Zepp region origin");
  }
  return url.origin;
}

export class ZeppAuthProbe implements CredentialProbe {
  readonly #fetch: FetchFunction;
  readonly #now: () => Date;
  readonly #userAgent: string;

  constructor(options: ZeppAuthProbeOptions) {
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now;
    this.#userAgent = options.userAgent;
  }

  async verify(
    candidate: CredentialCandidate,
    signal = new AbortController().signal,
  ): Promise<void> {
    const origin = validateRegionOrigin(candidate.regionOrigin);
    if (!isValidZeppAccountId(candidate.accountId)) {
      throw new ZeppProbeError("invalid_account", "Invalid Zepp account identifier");
    }
    if (!candidate.accessToken || containsHeaderControlCharacter(candidate.accessToken)) {
      throw new ZeppProbeError("credentials_rejected", "Zepp credential is invalid");
    }

    const endTime = Math.floor(this.#now().getTime() / 1_000);
    const url = new URL(`${origin}/users/${candidate.accountId}/heartRate`);
    url.search = new URLSearchParams({
      endTime: String(endTime),
      limit: "1",
      startTime: String(endTime - 3_600),
      type: "2",
    }).toString();

    let response: Response;
    try {
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
      response = await awaitWithAbort(
        this.#fetch(url.toString(), {
          headers: {
            accept: "application/json",
            appname: "com.huami.midong",
            appplatform: "ios_phone",
            apptoken: candidate.accessToken,
            "user-agent": this.#userAgent,
          },
          method: "GET",
          redirect: "manual",
          signal: requestSignal,
        }),
        requestSignal,
      );
    } catch (error) {
      if (signal.aborted) {
        throw new ZeppProbeError("request_failed", "Zepp credential verification was cancelled");
      }
      if (error instanceof ZeppProbeError) throw error;
      throw new ZeppProbeError("network_unavailable", "Zepp region service is unavailable");
    }

    if (response.status === 401 || response.status === 403) {
      throw new ZeppProbeError("credentials_rejected", "Zepp rejected the credential");
    }
    if (response.status >= 300 && response.status < 400) {
      throw new ZeppProbeError("unexpected_redirect", "Zepp returned an unexpected redirect");
    }
    if (response.status === 429 || response.status >= 500) {
      throw new ZeppProbeError("service_unavailable", "Zepp region service is unavailable");
    }
    if (!response.ok) {
      throw new ZeppProbeError("request_failed", "Zepp credential verification failed");
    }

    try {
      const body: unknown = await response.json();
      if (typeof body !== "object" || body === null) throw new Error("not structured JSON");
    } catch {
      throw new ZeppProbeError("invalid_response", "Zepp returned an invalid response");
    }
  }
}
