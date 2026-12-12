export type MissingReason = "not_fetched" | "not_provided" | "source_gap" | "unsupported";

export interface MissingValue {
  reason: MissingReason;
  state: "missing";
}

export type ObservedValue<Value> = MissingValue | { state: "observed"; value: Value };

export function missing(reason: MissingReason): MissingValue {
  return { reason, state: "missing" };
}

export function observed<Value>(value: Value): ObservedValue<Value> {
  return { state: "observed", value };
}
