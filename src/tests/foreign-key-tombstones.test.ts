import { strict as assert } from "node:assert";
import { test } from "node:test";

import { ForeignKeyConstraintEngine } from "../constraints/ForeignKeyConstraintEngine.ts";
import { MergeEngine } from "../crdt/MergeEngine.ts";
import { SyncManager } from "../sync/SyncManager.ts";
import type { ForeignKeySchema, LamportTimestamp, Operation, OperationField, PeerId, ScalarValue } from "../core/types.ts";

const PARENTS = "parents";
const CHILDREN = "children";
const PEER_IDS = ["A", "B", "C", "D"] as const;

const RESTRICT_FK: ForeignKeySchema = Object.freeze({
  name: "children.parent_id",
  table: CHILDREN,
  columns: ["parent_id"],
  parentTable: PARENTS,
  parentColumns: ["id"],
  onDelete: "restrict",
});

const SET_NULL_FK: ForeignKeySchema = Object.freeze({
  ...RESTRICT_FK,
  name: "children.parent_id.set_null",
  onDelete: "set_null",
});

const CASCADE_FK: ForeignKeySchema = Object.freeze({
  ...RESTRICT_FK,
  name: "children.parent_id.cascade",
  onDelete: "cascade",
});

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
  table: string,
  pk: string,
  field: OperationField,
  value: ScalarValue,
  type: "set" | "delete" = "set",
): Operation {
  return Object.freeze({
    op_id: `${peerId}-${counter}-${table}-${pk}-${field}`,
    type,
    table,
    pk,
    field,
    value,
    ts: ts(counter, peerId),
    peer_id: peerId,
  });
}

function tables(peer: SyncManager) {
  return new Map([
    [PARENTS, MergeEngine.fromLog(PARENTS, peer.getOperationLog())],
    [CHILDREN, MergeEngine.fromLog(CHILDREN, peer.getOperationLog())],
  ]);
}

function fk(peer: SyncManager, constraint: ForeignKeySchema) {
  const allTables = tables(peer);
  return ForeignKeyConstraintEngine.evaluate(allTables.get(CHILDREN)!, allTables, [constraint]);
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

function syncPairs(peers: readonly SyncManager[], pairs: readonly (readonly [number, number])[]): void {
  for (const [left, right] of pairs) {
    peers[left].sync_with(peers[right]);
  }
}

function converge(seed: number, peers: readonly SyncManager[], rounds = 6): void {
  const random = new Random(seed);

  for (let round = 0; round < rounds; round += 1) {
    syncPairs(peers, random.shuffle(fullMeshPairs(peers.length)));
  }
}

function assertSameFkHash(peers: readonly SyncManager[], constraint: ForeignKeySchema): void {
  const hashes = peers.map((peer) => fk(peer, constraint).resultHash);
  const parentHashes = peers.map((peer) => tables(peer).get(PARENTS)!.tableHash);
  const childHashes = peers.map((peer) => tables(peer).get(CHILDREN)!.tableHash);

  assert.equal(new Set(hashes).size, 1, hashes.join(", "));
  assert.equal(new Set(parentHashes).size, 1, parentHashes.join(", "));
  assert.equal(new Set(childHashes).size, 1, childHashes.join(", "));
}

test("restrict FK: parent delete vs child insert converges to blocked child with tombstoned parent", () => {
  const a = new SyncManager("A");
  const b = new SyncManager("B");

  a.appendLocalOperation(op("A", 1, PARENTS, "p1", "name", "Parent"));
  a.sync_with(b);

  a.appendLocalOperation(op("A", 3, PARENTS, "p1", "__tombstone__", null, "delete"));
  b.appendLocalOperation(op("B", 3, CHILDREN, "c1", "parent_id", "p1"));
  b.appendLocalOperation(op("B", 4, CHILDREN, "c1", "name", "Child"));

  for (const [left, right] of [[a, b], [b, a], [a, b], [b, a]] as const) {
    left.sync_with(right);
  }

  const resultA = fk(a, RESTRICT_FK);
  const resultB = fk(b, RESTRICT_FK);

  assert.equal(resultA.resultHash, resultB.resultHash);
  assert.equal(resultA.activeRows.has("c1"), false);
  assert.equal(resultA.blockedRows.has("c1"), true);
  assert.equal(resultA.decisions.get("c1")?.[0].visibility, "fk_blocked");
  assert.equal(resultA.decisions.get("c1")?.[0].parentRowId, "p1");
  assert.equal(tables(a).get(PARENTS)!.get("p1")?.tombstone?.deleted, true);
});

test("set-null FK keeps child active with derived null parent reference", () => {
  const a = new SyncManager("A");
  const b = new SyncManager("B");

  a.appendLocalOperation(op("A", 1, PARENTS, "p1", "name", "Parent"));
  a.sync_with(b);
  a.appendLocalOperation(op("A", 3, PARENTS, "p1", "__tombstone__", null, "delete"));
  b.appendLocalOperation(op("B", 3, CHILDREN, "c1", "parent_id", "p1"));
  a.sync_with(b);

  const result = fk(a, SET_NULL_FK);

  assert.equal(result.activeRows.has("c1"), true);
  assert.equal(result.blockedRows.has("c1"), false);
  assert.deepEqual(result.derivedValues.get("c1"), { parent_id: null });
  assert.equal(result.decisions.get("c1")?.[0].visibility, "derived_null");
});

test("cascade FK is derived-hidden only and child recovers when parent is recreated", () => {
  const a = new SyncManager("A");
  const b = new SyncManager("B");

  a.appendLocalOperation(op("A", 1, PARENTS, "p1", "name", "Parent"));
  a.sync_with(b);

  a.appendLocalOperation(op("A", 3, PARENTS, "p1", "__tombstone__", null, "delete"));
  b.appendLocalOperation(op("B", 3, CHILDREN, "c1", "parent_id", "p1"));
  b.appendLocalOperation(op("B", 4, CHILDREN, "c1", "name", "Child"));
  a.sync_with(b);

  const hidden = fk(a, CASCADE_FK);
  assert.equal(hidden.hiddenRows.has("c1"), true);
  assert.equal(hidden.activeRows.has("c1"), false);
  assert.equal(tables(a).get(CHILDREN)!.get("c1")?.tombstone, undefined);

  b.appendLocalOperation(op("B", 5, PARENTS, "p1", "name", "Parent returns"));
  converge(101, [a, b]);

  const recovered = fk(a, CASCADE_FK);
  assert.equal(recovered.activeRows.has("c1"), true);
  assert.equal(recovered.hiddenRows.has("c1"), false);
  assert.equal(recovered.decisions.get("c1")?.[0].visibility, "visible");
});

test("randomized FK partition healing converges on identical visibility decisions", () => {
  for (const seed of [1201, 1202, 1203, 1204]) {
    const random = new Random(seed);
    const peers = PEER_IDS.map((peerId) => new SyncManager(peerId));

    peers[0].appendLocalOperation(op("A", 1, PARENTS, "p1", "name", "Parent 1"));
    peers[1].appendLocalOperation(op("B", 1, PARENTS, "p2", "name", "Parent 2"));
    syncPairs(peers, random.shuffle([[0, 1], [2, 3], [0, 2], [1, 3]] as const));

    peers[0].appendLocalOperation(op("A", 4, PARENTS, "p1", "__tombstone__", null, "delete"));
    peers[1].appendLocalOperation(op("B", 4, CHILDREN, "c1", "parent_id", "p1"));
    peers[2].appendLocalOperation(op("C", 4, CHILDREN, "c2", "parent_id", "p2"));
    peers[3].appendLocalOperation(op("D", 4, CHILDREN, "c3", "parent_id", "missing"));

    for (let cycle = 0; cycle < 4; cycle += 1) {
      syncPairs(peers, random.shuffle([[0, 1], [2, 3]] as const));
      peers[1].sync_with(peers[2]);
      syncPairs(peers, random.shuffle(fullMeshPairs(peers.length)));
    }

    assertSameFkHash(peers, RESTRICT_FK);

    const result = fk(peers[0], RESTRICT_FK);
    assert.equal(result.blockedRows.has("c1"), true);
    assert.equal(result.activeRows.has("c2"), true);
    assert.equal(result.blockedRows.has("c3"), true);
  }
});
