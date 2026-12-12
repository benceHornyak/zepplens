import { signInToZepp } from "@dofek/zepp-client";
import { AuthenticationError, type CredentialCandidate } from "@zepplens/application";
import { isValidZeppAccountId, isValidZeppToken } from "./credential-validation";

// The pinned client supports only US2. Never try alternative hosts with a password.
const regionOrigin = "https://api-mifit-us2.zepp.com";
const origins = new Set(["https://api-user-us2.zepp.com", regionOrigin]);

export async function signInWithEmail(
  email: string,
  password: string,
  signal: AbortSignal,
  signIn = signInToZepp,
  transport: (input: Parameters<typeof fetch>[0], init: RequestInit) => Promise<Response> = fetch,
): Promise<CredentialCandidate> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  const request = async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!origins.has(url.origin) || url.username || url.password || init?.method !== "POST")
      throw new Error("Unexpected sign-in destination");
    deadline.throwIfAborted();
    const response = await transport(input, { ...init, signal: deadline, redirect: "manual" });
    if (response.status === 429)
      throw new AuthenticationError(
        "service_unavailable",
        "Zepp limited sign-in attempts. Try later.",
      );
    return response;
  };
  try {
    deadline.throwIfAborted();
    const session = await signIn(
      email,
      password,
      Object.assign(request, { preconnect: fetch.preconnect }),
    );
    deadline.throwIfAborted();
    if (
      typeof session.userId !== "string" ||
      !isValidZeppAccountId(session.userId) ||
      typeof session.appToken !== "string" ||
      !isValidZeppToken(session.appToken) ||
      session.appToken.trim() !== session.appToken
    )
      throw new Error("Invalid sign-in result");
    return { accountId: session.userId, accessToken: session.appToken, regionOrigin };
  } catch (error) {
    // The dependency can include private response bodies in its errors.
    if (signal.aborted) throw new AuthenticationError("cancelled", "Sign-in cancelled");
    if (error instanceof AuthenticationError && error.code === "service_unavailable") throw error;
    throw new AuthenticationError(
      "verification_failed",
      "Zepp email sign-in could not be completed. This experimental option supports US2 email accounts only. For other regions, social sign-in or a challenge, use the browser guide.",
    );
  }
}
