import { describe, expect, test } from "bun:test";
import { parseEncryptedStoreOption, readPipedPassphrase } from "./encrypted-store-options";

describe("parseEncryptedStoreOption", () => {
  test("removes one explicit encrypted-store flag from headless login modes", () => {
    expect(parseEncryptedStoreOption(["--har", "export.har", "--encrypted-store"])).toEqual({
      encrypted: true,
      loginArgs: ["--har", "export.har"],
    });
    expect(parseEncryptedStoreOption(["--encrypted-store", "--check"])).toEqual({
      encrypted: true,
      loginArgs: ["--check"],
    });
    expect(parseEncryptedStoreOption(["--check"])).toEqual({
      encrypted: false,
      loginArgs: ["--check"],
    });
  });

  test("rejects browser mode or duplicate encrypted-store flags", () => {
    expect(() => parseEncryptedStoreOption(["--encrypted-store"])).toThrow(
      "Encrypted storage is available only with --har or --check",
    );
    expect(() =>
      parseEncryptedStoreOption(["--check", "--encrypted-store", "--encrypted-store"]),
    ).toThrow("--encrypted-store may be specified only once");
  });
});

describe("readPipedPassphrase", () => {
  test("reads one bounded line without returning the newline", async () => {
    const stream = new Blob(["a sufficiently long passphrase\r\n"]).stream();
    await expect(readPipedPassphrase(stream)).resolves.toBe("a sufficiently long passphrase");
  });

  test("rejects interactive, multiline, and oversized input", async () => {
    await expect(readPipedPassphrase(new Blob(["value"]).stream(), true)).rejects.toThrow(
      "must be piped through standard input",
    );
    await expect(readPipedPassphrase(new Blob(["line one\nline two\n"]).stream())).rejects.toThrow(
      "must contain exactly one line",
    );
    await expect(readPipedPassphrase(new Blob(["x".repeat(1_025)]).stream())).rejects.toThrow(
      "must not exceed 1024 bytes",
    );
  });
});
