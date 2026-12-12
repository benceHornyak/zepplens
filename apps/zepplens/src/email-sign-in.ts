import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { signInWithEmail } from "@zepplens/infrastructure";
import { CliError } from "./cli";

export async function promptEmailSignIn(signal: AbortSignal) {
  if (!process.stdin.isTTY || !process.stderr.isTTY)
    throw new CliError("Email sign-in needs an interactive terminal. Do not pipe your password.");
  const terminal = process.stderr;
  terminal.write(
    "Experimental Zepp email sign-in · US2 only\n" +
      "An unofficial client will send your credentials to Zepp’s US service.\n" +
      "Only continue for your own US2 account. ZeppLens saves the verified session, never the password.\n" +
      "Both entries are hidden. Press Ctrl+C to cancel.\n",
  );
  const abort = new AbortController();
  const stop = AbortSignal.any([abort.signal, signal]);
  // Suppress readline echo and history for both prompts.
  const reader = createInterface({
    input: process.stdin,
    terminal: true,
    historySize: 0,
    output: new Writable({
      write(_chunk, _encoding, done) {
        done();
      },
    }),
  });
  reader.once("SIGINT", () => abort.abort());
  reader.once("close", () => abort.abort());
  let email: string;
  let password: string;
  try {
    terminal.write("Zepp email: ");
    email = (await reader.question("", { signal: stop })).trim();
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new CliError("Enter a Zepp email address.");
    terminal.write("\nZepp password: ");
    password = await reader.question("", { signal: stop });
    if (!password) throw new CliError("A password is required.");
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError("Email sign-in cancelled.");
  } finally {
    reader.close();
    terminal.write("\n");
  }
  return signInWithEmail(email, password, signal);
}
