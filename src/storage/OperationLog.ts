import type { LamportTimestamp, Operation, OperationKey } from "../core/types.ts";
import { canonicalize, stableHash } from "../core/canonical.ts";
import { compareOperationOrder } from "../core/ordering.ts";

export class OperationLog {
  private readonly operationsById: ReadonlyMap<OperationKey, Operation>;

  constructor(operations: readonly Operation[] = []) {
    const next = new Map<OperationKey, Operation>();

    for (const operation of operations) {
      const frozen = freezeOperation(operation);
      const existing = next.get(frozen.op_id);

      if (existing && canonicalize(existing) !== canonicalize(frozen)) {
        throw new Error(`conflicting immutable operation: ${frozen.op_id}`);
      }

      next.set(frozen.op_id, frozen);
    }

    this.operationsById = next;
  }

  append(operation: Operation): OperationLog {
    const existing = this.operationsById.get(operation.op_id);
    const frozen = freezeOperation(operation);

    if (existing) {
      if (canonicalize(existing) !== canonicalize(frozen)) {
        throw new Error(`conflicting immutable operation: ${operation.op_id}`);
      }

      return this;
    }

    return new OperationLog([...this.operationsById.values(), frozen]);
  }

  merge(other: OperationLog): OperationLog {
    let merged: OperationLog = this;

    for (const operation of other.toArray()) {
      merged = merged.append(operation);
    }

    return merged;
  }

  compactAfter(watermark: LamportTimestamp): OperationLog {
    return new OperationLog(
      this.toArray().filter((operation) => {
        if (operation.peer_id !== watermark.peerId) {
          return true;
        }

        return operation.ts.counter > watermark.counter;
      }),
    );
  }

  has(opId: OperationKey): boolean {
    return this.operationsById.has(opId);
  }

  get size(): number {
    return this.operationsById.size;
  }

  toArray(): readonly Operation[] {
    return Object.freeze([...this.operationsById.values()].sort(compareOperationOrder));
  }

  hash(): string {
    return stableHash(this.toArray());
  }
}

function freezeOperation(operation: Operation): Operation {
  return Object.freeze({
    ...operation,
    ts: Object.freeze({ ...operation.ts }),
  });
}

