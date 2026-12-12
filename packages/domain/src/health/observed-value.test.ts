import { describe, expect, test } from "bun:test";
import { missing, observed } from "./observed-value";

describe("ObservedValue", () => {
  test("keeps an observed zero distinct from every missing state", () => {
    expect(observed(0)).toEqual({ state: "observed", value: 0 });
    expect(missing("not_provided")).toEqual({
      reason: "not_provided",
      state: "missing",
    });
    expect(observed(0)).not.toEqual(missing("not_fetched"));
  });

  test("represents source gaps and unsupported metrics explicitly", () => {
    expect(missing("source_gap").reason).toBe("source_gap");
    expect(missing("unsupported").reason).toBe("unsupported");
  });
});
