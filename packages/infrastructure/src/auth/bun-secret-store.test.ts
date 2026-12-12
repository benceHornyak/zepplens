import { describe, expect, test } from "bun:test";
import { BunSecretStore, type BunSecretsApi } from "./bun-secret-store";

describe("BunSecretStore", () => {
  test("uses a fixed service and credential name", async () => {
    const calls: unknown[] = [];
    const api: BunSecretsApi = {
      delete: async (options) => {
        calls.push(["delete", options]);
        return true;
      },
      get: async (options) => {
        calls.push(["get", options]);
        return "stored-secret";
      },
      set: async (options) => {
        calls.push(["set", options]);
      },
    };
    const store = new BunSecretStore(api);

    await store.save("new-secret");
    await expect(store.load()).resolves.toBe("stored-secret");
    await store.delete();

    const key = { name: "zepp-access-token", service: "dev.zepplens.ZeppLens" };
    expect(calls).toEqual([
      ["set", { ...key, value: "new-secret" }],
      ["get", key],
      ["delete", key],
    ]);
  });

  test("rejects an empty secret before calling the OS store", async () => {
    let called = false;
    const api: BunSecretsApi = {
      delete: async () => false,
      get: async () => null,
      set: async () => {
        called = true;
      },
    };
    const store = new BunSecretStore(api);

    await expect(store.save("  ")).rejects.toThrow("Credential is empty");
    expect(called).toBe(false);
  });
});
