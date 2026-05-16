import assert from "node:assert/strict";
import test from "node:test";

import { MergeEngine } from "../crdt/MergeEngine.ts";
import { OperationLog } from "../storage/OperationLog.ts";
import type {
  LamportTimestamp,
  Operation,
  OperationField,
  PeerId,
  RowId,
  ScalarValue,
} from "../core/types.ts";

interface Replica {
  readonly peerId: PeerId;
  readonly log: OperationLog;
}

interface GeneratedCase {
  readonly replicas: readonly Replica[];
  readonly operations: readonly Operation[];
}

const TABLE = "items";
const PEERS = ["peer_a", "peer_b", "peer_c", "peer_d"] as const;
const ROWS = ["row_1", "row_2", "row_3", "row_4", "row_5"] as const;
const FIELDS = ["name", "qty", "status", "owner"] as const;
const VALUES: readonly ScalarValue[] = [
  null,
  true,
  false,
  0,
  1,
  7,
  "draft",
  "ready",
  "done",
  "blocked",
];

class SeededRandom {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  next(): number {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return this.state / 0x100000000;
  }

  int(maxExclusive: number): number {
    return Math.floor(this.next() * maxExclusive);
  }

  pick<T>(items: readonly T[]): T {
    return items[this.int(items.length)];
  }

  chance(probability: number): boolean {
    return this.next() < probability;
  }

  shuffle<T>(items: readonly T[]): T[] {
    const copy = [...items];

    for (let index = copy.length - 1; index > 0; index -= 1) {
      const swapIndex = this.int(index + 1);
      [copy[index], copy[swapIndex]] = [copy[swapIndex], copy[index]];
    }

    return copy;
  }
}

function ts(counter: number, peerId: PeerId): LamportTimestamp {
  return { counter, peerId };
}

function makeOperation(
  opId: string,
  peerId: PeerId,
  counter: number,
  pk: RowId,
  field: OperationField,
  value: ScalarValue,
  type: "set" | "delete",
): Operation {
  return Object.freeze({
    op_id: opId,
    type,
    table: TABLE,
    pk,
    field,
    value,
    ts: ts(counter, peerId),
    peer_id: peerId,
  });
}

function generateCase(seed: number, operationCount: number): GeneratedCase {
  const random = new SeededRandom(seed);
  const counters = new Map<PeerId, number>();
  const logs = new Map<PeerId, OperationLog>();
  const operations: Operation[] = [];

  for (const peerId of PEERS) {
    counters.set(peerId, 0);
    logs.set(peerId, new OperationLog());
  }

  for (let index = 0; index < operationCount; index += 1) {
    const peerId = random.pick(PEERS);
    const counter = (counters.get(peerId) ?? 0) + 1;
    counters.set(peerId, counter);

    const isDelete = random.chance(0.18);
    const field = isDelete ? "__tombstone__" : random.pick(FIELDS);
    const value = isDelete ? null : random.pick(VALUES);
    const operation = makeOperation(
      `${peerId}:${counter}:${index}`,
      peerId,
      counter,
      random.pick(ROWS),
      field,
      value,
      isDelete ? "delete" : "set",
    );

    operations.push(operation);
    logs.set(peerId, logs.get(peerId)!.append(operation));
  }

  return {
    operations,
    replicas: PEERS.map((peerId) => ({
      peerId,
      log: logs.get(peerId)!,
    })),
  };
}

function syncPair(left: Replica, right: Replica): readonly [Replica, Replica] {
  const merged = MergeEngine.mergeLogs(left.log, right.log);

  return [
    { peerId: left.peerId, log: merged },
    { peerId: right.peerId, log: merged },
  ];
}

function syncSchedule(
  replicas: readonly Replica[],
  pairs: readonly (readonly [number, number])[],
): readonly Replica[] {
  const next = [...replicas];

  for (const [leftIndex, rightIndex] of pairs) {
    const [left, right] = syncPair(next[leftIndex], next[rightIndex]);
    next[leftIndex] = left;
    next[rightIndex] = right;
  }

  return next;
}

function fullMeshPairs(): readonly (readonly [number, number])[] {
  const pairs: (readonly [number, number])[] = [];

  for (let left = 0; left < PEERS.length; left += 1) {
    for (let right = left + 1; right < PEERS.length; right += 1) {
      pairs.push([left, right]);
    }
  }

  return pairs;
}

function convergeWithRepeatedPairwiseSync(seed: number, replicas: readonly Replica[]): readonly Replica[] {
  const random = new SeededRandom(seed);
  let current = [...replicas];

  // Several randomized full-mesh rounds simulate different pairwise sync orderings.
  for (let round = 0; round < 6; round += 1) {
    current = [...syncSchedule(current, random.shuffle(fullMeshPairs()))];
  }

  return current;
}

function tableHashes(replicas: readonly Replica[]): readonly string[] {
  return replicas.map((replica) => MergeEngine.fromLog(TABLE, replica.log).tableHash);
}

function assertAllEqual(values: readonly string[]): void {
  assert.equal(new Set(values).size, 1, values.join(", "));
}

test("randomized concurrent updates converge across repeated pairwise sync", () => {
  for (const seed of [11, 22, 33, 44, 55]) {
    const generated = generateCase(seed, 80);
    const synced = convergeWithRepeatedPairwiseSync(seed + 1000, generated.replicas);

    assertAllEqual(tableHashes(synced));
    assertAllEqual(synced.map((replica) => replica.log.hash()));
  }
});

test("randomized different sync orderings converge to the same hash", () => {
  const generated = generateCase(20260515, 120);
  const firstOrdering = convergeWithRepeatedPairwiseSync(1, generated.replicas);
  const secondOrdering = convergeWithRepeatedPairwiseSync(999, generated.replicas);

  assertAllEqual(tableHashes(firstOrdering));
  assertAllEqual(tableHashes(secondOrdering));
  assert.equal(tableHashes(firstOrdering)[0], tableHashes(secondOrdering)[0]);
});

test("randomized tombstone merges converge and keep tombstones logical", () => {
  const generated = generateCase(707, 90);
  const synced = convergeWithRepeatedPairwiseSync(808, generated.replicas);
  const table = MergeEngine.fromLog(TABLE, synced[0].log);

  assertAllEqual(tableHashes(synced));
  assert.equal(
    [...table.rows.values()].some((row) => row.tombstone?.deleted === true),
    true,
  );
  assert.equal(
    [...table.rows.values()].every((row) => row.tombstone === undefined || row.tombstone.deleted_ts === row.tombstone.ts),
    true,
  );
});

test("randomized repeated sync is idempotent and changes nothing", () => {
  const generated = generateCase(4242, 100);
  const once = convergeWithRepeatedPairwiseSync(12, generated.replicas);
  const beforeTableHashes = tableHashes(once);
  const beforeLogHashes = once.map((replica) => replica.log.hash());
  const twice = convergeWithRepeatedPairwiseSync(12, once);

  assert.deepEqual(tableHashes(twice), beforeTableHashes);
  assert.deepEqual(twice.map((replica) => replica.log.hash()), beforeLogHashes);
});

test("randomized idempotent table merges keep identical hashes", () => {
  const generated = generateCase(5150, 70);
  const synced = convergeWithRepeatedPairwiseSync(6160, generated.replicas);
  const table = MergeEngine.fromLog(TABLE, synced[0].log);
  const mergedWithSelf = MergeEngine.mergeTables(table, table);

  assert.equal(mergedWithSelf.tableHash, table.tableHash);
});

