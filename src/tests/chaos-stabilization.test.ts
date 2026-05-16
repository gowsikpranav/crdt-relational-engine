import { strict as assert } from "node:assert";
import { test } from "node:test";

import { UniqueConstraintEngine } from "../constraints/UniqueConstraintEngine.ts";
import { MergeEngine } from "../crdt/MergeEngine.ts";
import { SyncManager } from "../sync/SyncManager.ts";
import type { LamportTimestamp, Operation, OperationField, PeerId, RowId, ScalarValue } from "../core/types.ts";
import type { UniqueConstraint } from "../indexes/UniqueIndex.ts";

const TABLE = "chaos_users";
const UNIQUE_EMAIL: UniqueConstraint = Object.freeze({
  name: "chaos_users.email",
  table: TABLE,
  columns: ["email"],
});
const PEERS = ["A", "B", "C", "D", "E"] as const;
const ROWS = ["u1", "u2", "u3", "u4", "u5", "u6"] as const;
const EMAILS = ["alpha@example.com", "bravo@example.com", "charlie@example.com"] as const;

class Random {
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

function op(
  peerId: PeerId,
  counter: number,
  sequence: number,
  pk: RowId,
  field: OperationField,
  value: ScalarValue,
  type: "set" | "delete" = "set",
): Operation {
  return Object.freeze({
    op_id: `${peerId}:${counter}:${sequence}:${TABLE}:${pk}:${field}`,
    type,
    table: TABLE,
    pk,
    field,
    value,
    ts: ts(counter, peerId),
    peer_id: peerId,
  });
}

function peers(): SyncManager[] {
  return PEERS.map((peerId) => new SyncManager(peerId));
}

function table(peer: SyncManager) {
  return MergeEngine.fromLog(TABLE, peer.getOperationLog());
}

function uniqueHash(peer: SyncManager): string {
  return UniqueConstraintEngine.evaluate(table(peer), [UNIQUE_EMAIL]).resultHash;
}

function fullMeshPairs(peerCount: number): readonly (readonly [number, number])[] {
  const pairs: (readonly [number, number])[] = [];

  for (let left = 0; left < peerCount; left += 1) {
    for (let right = left + 1; right < peerCount; right += 1) {
      pairs.push([left, right]);
    }
  }

  return pairs;
}

function syncPairs(peersToSync: readonly SyncManager[], pairs: readonly (readonly [number, number])[]): boolean {
  let changed = false;

  for (const [left, right] of pairs) {
    changed = peersToSync[left].sync_with(peersToSync[right]).changed || changed;
  }

  return changed;
}

function converge(seed: number, peersToSync: readonly SyncManager[], rounds = 7): void {
  const random = new Random(seed);

  for (let round = 0; round < rounds; round += 1) {
    syncPairs(peersToSync, random.shuffle(fullMeshPairs(peersToSync.length)));
  }
}

function hashes(peersToHash: readonly SyncManager[]): readonly string[] {
  return peersToHash.map((peer) => table(peer).tableHash);
}

function assertAllEqual(values: readonly string[]): void {
  assert.equal(new Set(values).size, 1, values.join(", "));
}

function assertUniqueEmails(peer: SyncManager): void {
  const result = UniqueConstraintEngine.evaluate(table(peer), [UNIQUE_EMAIL]);
  const liveEmails = [...result.winners.values()]
    .map((row) => row.values().email)
    .filter((email) => email !== undefined && email !== null);

  assert.equal(liveEmails.length, new Set(liveEmails).size);
}

test("chaos: duplicate and delayed delivery are idempotent", () => {
  const random = new Random(4401);
  const replicas = peers();
  const operations = [
    op("A", 1, 1, "u1", "email", "alpha@example.com"),
    op("B", 1, 2, "u2", "email", "bravo@example.com"),
    op("C", 1, 3, "u3", "name", "Cora"),
    op("D", 1, 4, "u4", "__tombstone__", null, "delete"),
  ];

  for (const operation of random.shuffle([...operations, ...operations, operations[0], operations[2]])) {
    random.pick(replicas).apply_remote_ops([operation]);
  }

  converge(4402, replicas);
  assertAllEqual(hashes(replicas));
  assertAllEqual(replicas.map((peer) => peer.getOperationLog().hash()));

  const beforeHashes = hashes(replicas);
  const beforeLogHashes = replicas.map((peer) => peer.getOperationLog().hash());
  const beforeSizes = replicas.map((peer) => peer.getOperationLog().size);

  for (const peer of replicas) {
    peer.apply_remote_ops(operations);
  }

  assert.deepEqual(hashes(replicas), beforeHashes);
  assert.deepEqual(replicas.map((peer) => peer.getOperationLog().hash()), beforeLogHashes);
  assert.deepEqual(replicas.map((peer) => peer.getOperationLog().size), beforeSizes);
});

test("chaos: repeated pairwise sync stabilizes after first exchange", () => {
  const a = new SyncManager("A");
  const b = new SyncManager("B");

  a.appendLocalOperation(op("A", 1, 1, "u1", "email", "alpha@example.com"));
  b.appendLocalOperation(op("B", 1, 2, "u2", "email", "bravo@example.com"));

  assert.equal(a.sync_with(b).changed, true);
  const before = [table(a).tableHash, table(b).tableHash, a.getOperationLog().hash(), b.getOperationLog().hash()];

  for (let repeat = 0; repeat < 4; repeat += 1) {
    assert.equal(a.sync_with(b).changed, false);
  }

  assert.deepEqual(
    [table(a).tableHash, table(b).tableHash, a.getOperationLog().hash(), b.getOperationLog().hash()],
    before,
  );
});

test("chaos: A-B-C and C-A-B sync schedules produce identical final hashes", () => {
  const build = () => {
    const replicas = [new SyncManager("A"), new SyncManager("B"), new SyncManager("C")];
    replicas[0].appendLocalOperation(op("A", 1, 1, "u1", "email", "alpha@example.com"));
    replicas[1].appendLocalOperation(op("B", 1, 2, "u2", "email", "bravo@example.com"));
    replicas[2].appendLocalOperation(op("C", 1, 3, "u1", "name", "Concurrent name"));
    return replicas;
  };
  const abc = build();
  const cab = build();

  for (let round = 0; round < 4; round += 1) {
    abc[0].sync_with(abc[1]);
    abc[1].sync_with(abc[2]);
    cab[2].sync_with(cab[0]);
    cab[0].sync_with(cab[1]);
  }

  assertAllEqual(hashes(abc));
  assertAllEqual(hashes(cab));
  assert.equal(hashes(abc)[0], hashes(cab)[0]);
});

test("chaos: partition healing converges with concurrent uniqueness and tombstones", () => {
  const replicas = peers();
  let sequence = 0;

  for (let index = 0; index < replicas.length; index += 1) {
    const peer = replicas[index];
    peer.appendLocalOperation(op(peer.peerId, 1, sequence++, ROWS[index], "email", EMAILS[index % EMAILS.length]));
    peer.appendLocalOperation(op(peer.peerId, 2, sequence++, ROWS[index], "name", `name-${peer.peerId}`));
  }

  replicas[0].appendLocalOperation(op("A", 3, sequence++, "u1", "__tombstone__", null, "delete"));
  replicas[3].appendLocalOperation(op("D", 3, sequence++, "u1", "name", "delayed update"));

  for (let cycle = 0; cycle < 4; cycle += 1) {
    syncPairs(replicas, [[0, 1], [2, 3]] as const);
    replicas[1].sync_with(replicas[2]);
    syncPairs(replicas, fullMeshPairs(replicas.length));
  }

  assertAllEqual(hashes(replicas));
  assertAllEqual(replicas.map(uniqueHash));
  assertUniqueEmails(replicas[0]);
});

test("chaos: concurrent delete and update resolve deterministically in any operation order", () => {
  const insert = op("A", 1, 1, "u1", "email", "alpha@example.com");
  const update = op("B", 3, 2, "u1", "name", "late name");
  const deleteRow = op("A", 3, 3, "u1", "__tombstone__", null, "delete");

  const updateFirst = MergeEngine.applyOperations(TABLE, [insert, update, deleteRow]);
  const deleteFirst = MergeEngine.applyOperations(TABLE, [deleteRow, update, insert]);

  assert.equal(updateFirst.tableHash, deleteFirst.tableHash);
  assert.equal(updateFirst.get("u1")?.isDeleted(), true);
  assert.equal(deleteFirst.get("u1")?.isDeleted(), true);

  const resurrect = op("C", 4, 4, "u1", "name", "resurrected");
  const resurrected = MergeEngine.applyOperations(TABLE, [insert, update, deleteRow, resurrect]);

  assert.equal(resurrected.get("u1")?.isDeleted(), false);
  assert.deepEqual(resurrected.get("u1")?.values(), {
    name: "resurrected",
  });
});
