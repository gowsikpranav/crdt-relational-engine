import { strict as assert } from "node:assert";
import { test } from "node:test";

import { MergeEngine } from "../crdt/MergeEngine.ts";
import { SyncManager } from "../sync/SyncManager.ts";
import type { LamportTimestamp, Operation, OperationField, PeerId, ScalarValue } from "../core/types.ts";

const TABLE = "users";

class Random {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  next(): number {
    this.state = (Math.imul(this.state, 1103515245) + 12345) >>> 0;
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
  pk: string,
  field: OperationField,
  value: ScalarValue,
  type: "set" | "delete" = "set",
): Operation {
  return Object.freeze({
    op_id: `${peerId}:${counter}:${pk}:${field}`,
    type,
    table: TABLE,
    pk,
    field,
    value,
    ts: ts(counter, peerId),
    peer_id: peerId,
  });
}

function tableHash(peer: SyncManager): string {
  return MergeEngine.fromLog(TABLE, peer.getOperationLog()).tableHash;
}

function allEqual(values: readonly string[]): void {
  assert.equal(new Set(values).size, 1, values.join(", "));
}

function syncPairs(peers: readonly SyncManager[], pairs: readonly (readonly [number, number])[]): void {
  for (const [left, right] of pairs) {
    peers[left].sync_with(peers[right]);
  }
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

test("unseen-only exchange sends A:3 when B already knows A:1 and A:2", () => {
  const a = new SyncManager("A");
  const b = new SyncManager("B");
  const op1 = op("A", 1, "u1", "name", "Alice");
  const op2 = op("A", 2, "u1", "email", "alice@example.com");
  const op3 = op("A", 3, "u1", "city", "Paris");

  a.appendLocalOperation(op1);
  a.appendLocalOperation(op2);
  a.appendLocalOperation(op3);
  b.apply_remote_ops([op1, op2]);

  assert.deepEqual(a.get_unseen_ops(b).map((operation) => operation.op_id), [op3.op_id]);
  assert.deepEqual(b.get_unseen_ops(a), []);

  const result = a.sync_with(b);

  assert.deepEqual(result.sent, { A: 1, B: 0 });
  assert.equal(a.getOperationLog().size, 3);
  assert.equal(b.getOperationLog().size, 3);
  assert.equal(tableHash(a), tableHash(b));
});

test("globally unique op_id deduplicates replay and rejects conflicting duplicates", () => {
  const a = new SyncManager("A");
  const original = op("A", 17, "u1", "name", "Alice");
  const duplicateReplay = op("A", 17, "u1", "name", "Alice");
  const conflictingDuplicate = Object.freeze({
    ...original,
    value: "Different",
  });

  a.appendLocalOperation(original);
  assert.equal(a.apply_remote_ops([duplicateReplay]), 0);
  assert.equal(a.getOperationLog().size, 1);
  assert.throws(() => a.apply_remote_ops([conflictingDuplicate]));
});

test("bidirectional sync exchanges unseen operations from both peers", () => {
  const a = new SyncManager("A");
  const b = new SyncManager("B");

  a.appendLocalOperation(op("A", 1, "u1", "name", "Alice"));
  b.appendLocalOperation(op("B", 1, "u1", "email", "alice@example.com"));

  const result = a.sync_with(b);
  const rowA = MergeEngine.fromLog(TABLE, a.getOperationLog()).get("u1")?.values();
  const rowB = MergeEngine.fromLog(TABLE, b.getOperationLog()).get("u1")?.values();

  assert.equal(result.changed, true);
  assert.deepEqual(rowA, { email: "alice@example.com", name: "Alice" });
  assert.deepEqual(rowB, rowA);
  assert.equal(a.getOperationLog().size, 2);
  assert.equal(b.getOperationLog().size, 2);
});

test("triple repeated sync is idempotent after first exchange", () => {
  const a = new SyncManager("A");
  const b = new SyncManager("B");

  a.appendLocalOperation(op("A", 1, "u1", "name", "Alice"));
  b.appendLocalOperation(op("B", 1, "u2", "name", "Bob"));

  const first = a.sync_with(b);
  const beforeA = a.getOperationLog().hash();
  const beforeB = b.getOperationLog().hash();
  const second = a.sync_with(b);
  const third = a.sync_with(b);

  assert.equal(first.changed, true);
  assert.equal(second.changed, false);
  assert.equal(third.changed, false);
  assert.deepEqual(second.sent, { A: 0, B: 0 });
  assert.deepEqual(third.sent, { A: 0, B: 0 });
  assert.equal(a.getOperationLog().hash(), beforeA);
  assert.equal(b.getOperationLog().hash(), beforeB);
});

test("repeated sync is idempotent and sends no unseen operations", () => {
  const a = new SyncManager("A");
  const b = new SyncManager("B");

  a.appendLocalOperation(op("A", 1, "u1", "name", "Alice"));
  b.appendLocalOperation(op("B", 1, "u2", "name", "Bob"));

  a.sync_with(b);
  const beforeA = a.getOperationLog().hash();
  const beforeB = b.getOperationLog().hash();
  const repeated = a.sync_with(b);

  assert.equal(repeated.changed, false);
  assert.deepEqual(repeated.sent, { A: 0, B: 0 });
  assert.equal(a.getOperationLog().hash(), beforeA);
  assert.equal(b.getOperationLog().hash(), beforeB);
});

test("A inserts row and B inserts row, then many random syncs converge to identical hashes", () => {
  const random = new Random(1207);
  const peers = [new SyncManager("A"), new SyncManager("B")];

  peers[0].appendLocalOperation(op("A", 1, "u1", "id", "u1"));
  peers[0].appendLocalOperation(op("A", 2, "u1", "name", "Alice"));
  peers[1].appendLocalOperation(op("B", 1, "u2", "id", "u2"));
  peers[1].appendLocalOperation(op("B", 2, "u2", "name", "Bob"));

  for (let index = 0; index < 20; index += 1) {
    const [left, right] = random.shuffle([0, 1] as const);
    peers[left].sync_with(peers[right]);
  }

  assert.equal(tableHash(peers[0]), tableHash(peers[1]));
  assert.deepEqual(MergeEngine.fromLog(TABLE, peers[0].getOperationLog()).visibleRows().map((row) => row.pk), ["u1", "u2"]);
});

test("sync order does not affect final converged state", () => {
  const peersA = ["A", "B", "C", "D"].map((peerId) => new SyncManager(peerId));
  const peersB = ["A", "B", "C", "D"].map((peerId) => new SyncManager(peerId));

  peersA[0].appendLocalOperation(op("A", 1, "u1", "name", "Alice"));
  peersA[1].appendLocalOperation(op("B", 1, "u1", "email", "a@example.com"));
  peersA[2].appendLocalOperation(op("C", 1, "u2", "name", "Cora"));
  peersA[3].appendLocalOperation(op("D", 1, "u2", "email", "c@example.com"));

  peersB[0].appendLocalOperation(op("A", 1, "u1", "name", "Alice"));
  peersB[1].appendLocalOperation(op("B", 1, "u1", "email", "a@example.com"));
  peersB[2].appendLocalOperation(op("C", 1, "u2", "name", "Cora"));
  peersB[3].appendLocalOperation(op("D", 1, "u2", "email", "c@example.com"));

  const forward = fullMeshPairs(peersA.length);
  const reverse = [...forward].reverse();

  for (let round = 0; round < 3; round += 1) {
    syncPairs(peersA, forward);
    syncPairs(peersB, reverse);
  }

  allEqual(peersA.map(tableHash));
  allEqual(peersB.map(tableHash));
  assert.equal(tableHash(peersA[0]), tableHash(peersB[0]));
});

test("partitioned peers converge after healing", () => {
  const peers = ["A", "B", "C", "D"].map((peerId) => new SyncManager(peerId));

  peers[0].appendLocalOperation(op("A", 1, "u1", "name", "Alice"));
  peers[1].appendLocalOperation(op("B", 1, "u1", "email", "a@example.com"));
  peers[2].appendLocalOperation(op("C", 1, "u2", "name", "Cora"));
  peers[3].appendLocalOperation(op("D", 1, "u2", "email", "c@example.com"));

  // Partition: A<->B and C<->D can sync internally, but not across groups.
  for (let round = 0; round < 2; round += 1) {
    peers[0].sync_with(peers[1]);
    peers[2].sync_with(peers[3]);
  }

  assert.notEqual(tableHash(peers[0]), tableHash(peers[2]));

  // Heal partition through pairwise links only.
  peers[1].sync_with(peers[2]);

  for (let round = 0; round < 3; round += 1) {
    syncPairs(peers, fullMeshPairs(peers.length));
  }

  allEqual(peers.map(tableHash));
});

test("three isolated peers converge after A-B, B-C, then A-C sync", () => {
  const a = new SyncManager("A");
  const b = new SyncManager("B");
  const c = new SyncManager("C");

  a.appendLocalOperation(op("A", 1, "u1", "name", "Alice"));
  b.appendLocalOperation(op("B", 1, "u2", "name", "Bob"));
  c.appendLocalOperation(op("C", 1, "u3", "name", "Cora"));

  a.sync_with(b);
  b.sync_with(c);
  a.sync_with(c);

  allEqual([a, b, c].map(tableHash));
  assert.equal(a.getOperationLog().size, 3);
  assert.equal(b.getOperationLog().size, 3);
  assert.equal(c.getOperationLog().size, 3);
});

test("A-B-C sync chain produces same state as C-A-B sync chain", () => {
  const abc = [new SyncManager("A"), new SyncManager("B"), new SyncManager("C")];
  const cab = [new SyncManager("A"), new SyncManager("B"), new SyncManager("C")];

  for (const peers of [abc, cab]) {
    peers[0].appendLocalOperation(op("A", 1, "u1", "name", "Alice"));
    peers[1].appendLocalOperation(op("B", 1, "u2", "name", "Bob"));
    peers[2].appendLocalOperation(op("C", 1, "u3", "name", "Cora"));
  }

  // A<->B<->C, repeated so transitive knowledge has time to cross both links.
  for (let round = 0; round < 3; round += 1) {
    abc[0].sync_with(abc[1]);
    abc[1].sync_with(abc[2]);
  }

  // C<->A<->B, same graph shape with a different order.
  for (let round = 0; round < 3; round += 1) {
    cab[2].sync_with(cab[0]);
    cab[0].sync_with(cab[1]);
  }

  allEqual(abc.map(tableHash));
  allEqual(cab.map(tableHash));
  assert.equal(tableHash(abc[0]), tableHash(cab[0]));
});

test("randomized pairwise sync converges and repeated sync changes nothing", () => {
  const random = new Random(90210);
  const peers = ["A", "B", "C", "D", "E"].map((peerId) => new SyncManager(peerId));
  const counters = new Map<PeerId, number>();
  const fields = ["name", "email", "city"] as const;
  const rows = ["u1", "u2", "u3", "u4"] as const;
  const values = ["Ada", "Grace", "Linus", "Paris", "Rome", "x@example.com"] as const;

  for (const peer of peers) {
    counters.set(peer.peerId, 0);
  }

  for (let index = 0; index < 80; index += 1) {
    const peer = random.pick(peers);
    const counter = (counters.get(peer.peerId) ?? 0) + 1;
    counters.set(peer.peerId, counter);

    peer.appendLocalOperation(op(
      peer.peerId,
      counter,
      random.pick(rows),
      random.pick(fields),
      random.pick(values),
    ));
  }

  for (let round = 0; round < 6; round += 1) {
    syncPairs(peers, random.shuffle(fullMeshPairs(peers.length)));
  }

  allEqual(peers.map(tableHash));

  const beforeLogHashes = peers.map((peer) => peer.getOperationLog().hash());
  const repeatedResults = fullMeshPairs(peers.length).map(([left, right]) => peers[left].sync_with(peers[right]));

  assert.equal(repeatedResults.every((result) => result.changed === false), true);
  assert.deepEqual(peers.map((peer) => peer.getOperationLog().hash()), beforeLogHashes);
});

test("peer summaries are compact and bounded by distinct writers", () => {
  const a = new SyncManager("A");
  const b = new SyncManager("B");

  a.appendLocalOperation(op("A", 1, "u1", "name", "Alice"));
  a.appendLocalOperation(op("A", 2, "u2", "name", "Ada"));
  b.appendLocalOperation(op("B", 1, "u3", "name", "Bob"));

  a.sync_with(b);

  assert.deepEqual(a.getVersionSummary(), { A: 2, B: 1 });
  assert.deepEqual(b.getVersionSummary(), { A: 2, B: 1 });
  assert.deepEqual(a.get_peer_version_summaries().B, { A: 2, B: 1 });
  assert.deepEqual(Object.keys(a.getVersionSummary()), ["A", "B"]);
});
