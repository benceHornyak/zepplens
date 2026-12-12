import { describe, expect, test } from "bun:test";
import { ContractValidationError, parseHealthStatus } from "./health-api";

const base = { counts: { coverage: 0, metrics: 0, rawRecords: 0 }, lastSync: null };

describe("status network exposure", () => {
  test("keeps the dashboard's actual network exposure", () => {
    expect(parseHealthStatus({ ...base, network: { exposure: "loopback" } }).network).toEqual({
      exposure: "loopback",
    });
    expect(parseHealthStatus({ ...base, network: { exposure: "lan" } }).network).toEqual({
      exposure: "lan",
    });
    expect(parseHealthStatus(base)).toEqual(base);
  });

  test("rejects an unknown exposure instead of guessing", () => {
    for (const network of [{ exposure: "public" }, { exposure: "lan", host: "0.0.0.0" }, null]) {
      expect(() => parseHealthStatus({ ...base, network })).toThrow(ContractValidationError);
    }
  });
});
