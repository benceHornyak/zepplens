import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuthMetadataInvalidError, JsonAuthMetadataStore } from "./json-auth-metadata-store";

const metadata = {
  accountId: "account_42",
  regionOrigin: "https://api-mifit-us3.zepp.com",
  verifiedAt: "2026-09-01T12:00:00.000Z",
};

describe("JsonAuthMetadataStore", () => {
  test("round-trips non-secret metadata in an owner-only file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-auth-"));
    const path = join(directory, "nested", "auth.json");
    const store = new JsonAuthMetadataStore(path);

    expect(await store.load()).toBeNull();
    await store.save(metadata);

    expect(await store.load()).toEqual(metadata);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual(metadata);
    if (process.platform !== "win32") {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }

    await store.delete();
    expect(await store.load()).toBeNull();
  });

  test("rejects malformed or unsafe persisted metadata", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-auth-"));
    const path = join(directory, "auth.json");
    const store = new JsonAuthMetadataStore(path);

    await Bun.write(path, "not-json");
    await expect(store.load()).rejects.toThrow("Authentication metadata is invalid");

    await Bun.write(path, JSON.stringify({ ...metadata, accessToken: "must-not-be-here" }));
    await expect(store.load()).rejects.toThrow("Authentication metadata is invalid");

    await Bun.write(path, JSON.stringify({ ...metadata, regionOrigin: "https://evil.example" }));
    await expect(store.load()).rejects.toThrow("Authentication metadata is invalid");
  });

  test("reports invalid persisted metadata with a typed error naming only the file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-auth-"));
    const path = join(directory, "auth.json");
    await Bun.write(path, JSON.stringify({ accountId: "account_42" }));

    const error = await new JsonAuthMetadataStore(path).load().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AuthMetadataInvalidError);
    expect((error as AuthMetadataInvalidError).path).toBe(path);
    expect((error as Error).message).toBe("Authentication metadata is invalid");
    expect((error as Error).message).not.toContain("account_42");
  });

  test("validates metadata before writing", async () => {
    const directory = await mkdtemp(join(tmpdir(), "zepplens-auth-"));
    const path = join(directory, "auth.json");
    const store = new JsonAuthMetadataStore(path);

    await expect(store.save({ ...metadata, verifiedAt: "not-a-timestamp" })).rejects.toThrow(
      "Authentication metadata is invalid",
    );
    expect(await store.load()).toBeNull();
  });
});
