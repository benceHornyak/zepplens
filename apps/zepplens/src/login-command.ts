import {
  AuthenticationError,
  type AuthMetadata,
  type CredentialCandidate,
} from "@zepplens/application";
import type { LoginHandoffSession } from "@zepplens/http";
import { parseZeppCredential } from "@zepplens/infrastructure";
import { type LoginCommand, parseLoginArguments } from "./cli";
import { readSingleLineFromStandardInput } from "./encrypted-store-options";

export async function readPipedCredential(
  stream: ReadableStream<Uint8Array>,
  interactive: boolean,
): Promise<CredentialCandidate> {
  const line = await readSingleLineFromStandardInput(stream, interactive, "Zepp credential", 4096);
  return parseZeppCredential(line);
}

export interface RunLoginDependencies {
  complete(candidate: CredentialCandidate, signal: AbortSignal): Promise<AuthMetadata>;
  extractCredential(value: unknown): CredentialCandidate;
  openBrowser(url: string): Promise<void>;
  emailSignIn(signal: AbortSignal): Promise<CredentialCandidate>;
  readCredential(): Promise<CredentialCandidate>;
  readHar(path: string): Promise<unknown>;
  startHandoff(
    onHar: (value: unknown, signal: AbortSignal) => Promise<void>,
    verified: AuthMetadata | undefined,
    checkStored: (signal: AbortSignal) => Promise<AuthMetadata>,
  ): LoginHandoffSession;
  verifyStored(signal: AbortSignal): Promise<AuthMetadata>;
  write(message: string): void;
}

export async function runLoginCommand(
  args: readonly string[],
  dependencies: RunLoginDependencies,
  signal?: AbortSignal,
  command: LoginCommand = "login",
): Promise<AuthMetadata> {
  const commandSignal = signal ?? new AbortController().signal;
  parseLoginArguments(args, command);
  const checkOnly = args.length === 1 && args[0] === "--check";
  const guided = command === "setup" && args.length === 1 && args[0] === "--open";
  let result: AuthMetadata | undefined;
  if (checkOnly || guided || (command === "setup" && args.length === 0)) {
    try {
      const stored = await dependencies.verifyStored(commandSignal);
      dependencies.write(`Stored Zepp authentication is valid for region ${stored.regionOrigin}.`);
      if (!guided) return stored;
      result = stored;
    } catch (error) {
      if (
        checkOnly ||
        commandSignal.aborted ||
        !(error instanceof AuthenticationError) ||
        (error.code !== "not_authenticated" && error.code !== "credentials_rejected")
      )
        throw error;
      if (error.code === "credentials_rejected") {
        dependencies.write("Zepp rejected the saved session. Please reconnect in your browser.");
      }
    }
  }
  if (args[0] === "--har" || args.includes("--credential-stdin") || args.includes("--email")) {
    const harPath = args[0] === "--har" && args[1];
    const candidate = harPath
      ? dependencies.extractCredential(await dependencies.readHar(harPath))
      : args.includes("--email")
        ? await dependencies.emailSignIn(commandSignal)
        : await dependencies.readCredential();
    result = await dependencies.complete(candidate, commandSignal);
    if (harPath || !args.includes("--open")) {
      reportSuccess(result, dependencies.write);
      if (harPath) dependencies.write("Delete the HAR file now that verification is complete.");
      return result;
    }
  }

  const session = dependencies.startHandoff(
    async (value, handoffSignal) => {
      result = await dependencies.complete(dependencies.extractCredential(value), handoffSignal);
    },
    result,
    async (handoffSignal) => {
      result = await dependencies.verifyStored(handoffSignal);
      return result;
    },
  );
  const cancel = () => session.cancel();

  try {
    if (signal?.aborted) cancel();
    else signal?.addEventListener("abort", cancel, { once: true });
    dependencies.write(`Opening the secure local login handoff: ${session.pageUrl}`);
    await dependencies.openBrowser(session.pageUrl);
    await session.completed;
    if (!result) throw new Error("Login handoff completed without authentication metadata");
    reportSuccess(result, dependencies.write);
    return result;
  } finally {
    // The listener stays attached through the bounded drain so an interrupt
    // during shutdown force-stops the server instead of being swallowed.
    try {
      await session.stop();
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  }
}

function reportSuccess(metadata: AuthMetadata, write: (message: string) => void): void {
  write(`Connected to Zepp region ${metadata.regionOrigin}.`);
}
