import type { LamportTimestamp, Operation, OperationKey, ScalarValue } from "../core/types.ts";
import { stableHash } from "../core/canonical.ts";
import { compareLamport } from "../core/ordering.ts";

export class LWWRegister {
  readonly value: ScalarValue;
  readonly ts: LamportTimestamp;
  readonly peerId: string;
  readonly opId: OperationKey;
  readonly valueHash: string;

  constructor(
    value: ScalarValue,
    ts: LamportTimestamp,
    peerId: string,
    opId: OperationKey,
  ) {
    this.value = value;
    this.ts = ts;
    this.peerId = peerId;
    this.opId = opId;
    this.valueHash = stableHash(value);
    Object.freeze(this);
  }

  static fromOperation(operation: Operation): LWWRegister {
    return new LWWRegister(operation.value, operation.ts, operation.peer_id, operation.op_id);
  }

  merge(other: LWWRegister): LWWRegister {
    const timestampOrder = compareLamport(this.ts, other.ts);

    if (timestampOrder > 0) {
      return this;
    }

    if (timestampOrder < 0) {
      return other;
    }

    // Same timestamp and peer should not happen for valid Lamport operations.
    // This fallback keeps malformed duplicate inputs deterministic.
    if (this.opId !== other.opId) {
      return this.opId < other.opId ? this : other;
    }

    return stableHash(this.value) <= stableHash(other.value) ? this : other;
  }
}
