import type { LamportTimestamp, Operation } from "./types.ts";

// Positive means `left` wins over `right`.
export function compareLamport(left: LamportTimestamp, right: LamportTimestamp): number {
  if (left.counter !== right.counter) {
    return left.counter - right.counter;
  }

  if (left.peerId === right.peerId) {
    return 0;
  }

  // Required tie-breaker: lexicographically smaller peer id wins.
  return left.peerId < right.peerId ? 1 : -1;
}

export function compareLamportAscending(left: LamportTimestamp, right: LamportTimestamp): number {
  const byCounter = left.counter - right.counter;
  if (byCounter !== 0) {
    return byCounter;
  }

  return left.peerId.localeCompare(right.peerId);
}

export function compareOperationOrder(left: Operation, right: Operation): number {
  const byTimestamp = compareLamportAscending(left.ts, right.ts);
  if (byTimestamp !== 0) {
    return byTimestamp;
  }

  return left.op_id.localeCompare(right.op_id);
}

export function timestampWins(left: LamportTimestamp, right: LamportTimestamp): boolean {
  return compareLamport(left, right) > 0;
}

