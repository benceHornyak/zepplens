import { describe, expect, test } from "bun:test";
import {
  MacOsKeychainSecretStore,
  type NativeCredentialProcess,
} from "./macos-keychain-secret-store";

describe("MacOsKeychainSecretStore", () => {
  test("passes a saved credential only over stdin and reads it back without the tool newline", async () => {
    const keychain = truncatingKeychain();
    const store = new MacOsKeychainSecretStore(keychain.run);

    await store.save("fixture-secret");
    expect(await store.load()).toBe("fixture-secret");
    await store.delete();

    const writes = keychain.invocations.filter(({ command }) => command === "/usr/bin/expect");
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.every(({ args }) => args.length === 2)).toBe(true);
    expect(writes.every(({ stdin }) => stdin?.endsWith("\n"))).toBe(true);
    expect(writes.every(({ args }) => !args.join(" ").includes("fixture-secret"))).toBe(true);
    expect(keychain.values.size).toBe(0);
  });

  test("maps absence and tool failures to fixed non-secret results", async () => {
    const absent = new MacOsKeychainSecretStore(async () => ({
      exitCode: 44,
      stderr: "fixture-secret must not escape",
      stdout: "",
    }));
    expect(await absent.load()).toBeNull();
    await absent.delete();

    const failing = new MacOsKeychainSecretStore(async () => ({
      exitCode: 1,
      stderr: "fixture-secret must not escape",
      stdout: "",
    }));
    try {
      await failing.save("fixture-secret");
      throw new Error("expected Keychain write failure");
    } catch (error) {
      expect((error as Error).message).toBe("macOS Keychain credential write failed");
      expect((error as Error).message).not.toContain("fixture-secret");
    }
  });

  test("round-trips credentials longer than the macOS prompt limit", async () => {
    const keychain = truncatingKeychain();
    const store = new MacOsKeychainSecretStore(keychain.run);
    const credential = "a".repeat(229);

    await store.save(credential);

    expect(await store.load()).toBe(credential);
  });
});

function accountFromProgram(program: string): string {
  return / -a ([^ ]+) -w/.exec(program)?.[1] ?? "";
}

function truncatingKeychain(): {
  invocations: NativeCredentialProcess[];
  run: (invocation: NativeCredentialProcess) => Promise<{
    exitCode: number;
    stderr: string;
    stdout: string;
  }>;
  values: Map<string, string>;
} {
  const invocations: NativeCredentialProcess[] = [];
  const values = new Map<string, string>();
  return {
    invocations,
    run: async (invocation) => {
      invocations.push(invocation);
      if (invocation.command === "/usr/bin/expect") {
        const program = invocation.args[1] ?? "";
        const account =
          invocation.args.length > 2 ? (invocation.args.at(-1) ?? "") : accountFromProgram(program);
        values.set(account, (invocation.stdin ?? "").replace(/\n$/, "").slice(0, 128));
        return { exitCode: 0, stderr: "", stdout: "" };
      }
      const account = invocation.args[invocation.args.indexOf("-a") + 1] ?? "";
      if (invocation.args.includes("find-generic-password")) {
        const value = values.get(account);
        return value === undefined
          ? { exitCode: 44, stderr: "", stdout: "" }
          : { exitCode: 0, stderr: "", stdout: `${value}\n` };
      }
      values.delete(account);
      return { exitCode: 0, stderr: "", stdout: "" };
    },
    values,
  };
}
