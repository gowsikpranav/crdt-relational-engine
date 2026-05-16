import assert from "node:assert/strict";
import test from "node:test";

import { LamportClock } from "../crdt/LamportClock.ts";
import { MergeEngine } from "../crdt/MergeEngine.ts";
import { OperationLog } from "../storage/OperationLog.ts";
import type { LamportTimestamp, Operation, OperationField, PeerId, ScalarValue } from "../core/types.ts";
import { LWWRegister } from "../crdt/LWWRegister.ts";
import { RowCRDT } from "../crdt/RowCRDT.ts";
import { TableCRDT } from "../crdt/TableCRDT.ts";

function ts(counter: number, peerId: PeerId): LamportTimestamp {
  return { counter, peerId };
}

function op(
  opId: string,
  peerId: PeerId,
  counter: number,
  pk: string,
  field: OperationField,
  value: ScalarValue,
  type: "set" | "delete" = "set",
): Operation {
  return Object.freeze({
    op_id: opId,
    type,
    table: "users",
    pk,
    field,
    value,
    ts: ts(counter, peerId),
    peer_id: peerId,
  });
}

test("LamportClock ticks locally and observes remote timestamps", () => {
  const clock = new LamportClock("peer_b");

  assert.deepEqual(clock.tick(), ts(1, "peer_b"));
  assert.deepEqual(clock.observe(ts(7, "peer_a")), ts(8, "peer_b"));
  assert.deepEqual(clock.tick(), ts(9, "peer_b"));
});

test("LWWRegister uses higher counter, then lexicographically smaller peer id", () => {
  const older = LWWRegister.fromOperation(op("a1", "peer_a", 1, "u1", "name", "old"));
  const newer = LWWRegister.fromOperation(op("b2", "peer_b", 2, "u1", "name", "new"));
  const peerTieWinner = LWWRegister.fromOperation(op("a3", "peer_a", 3, "u1", "name", "a"));
  const peerTieLoser = LWWRegister.fromOperation(op("b3", "peer_b", 3, "u1", "name", "b"));

  assert.equal(older.merge(newer).value, "new");
  assert.equal(peerTieWinner.merge(peerTieLoser).value, "a");
  assert.equal(peerTieLoser.merge(peerTieWinner).value, "a");
});

test("RowCRDT merges each field independently", () => {
  const left = RowCRDT.empty("users", "u1")
    .apply(op("a1", "peer_a", 1, "u1", "name", "Ada"))
    .apply(op("a2", "peer_a", 2, "u1", "city", "London"));

  const right = RowCRDT.empty("users", "u1")
    .apply(op("b1", "peer_b", 3, "u1", "name", "Grace"))
    .apply(op("b2", "peer_b", 1, "u1", "city", "Paris"));

  assert.deepEqual(left.merge(right).values(), {
    city: "London",
    name: "Grace",
  });
});

test("delete operations are tombstones and later writes can resurrect fields", () => {
  const row = RowCRDT.empty("users", "u1")
    .apply(op("a1", "peer_a", 1, "u1", "name", "Ada"))
    .apply(op("a2", "peer_a", 2, "u1", "__tombstone__", null, "delete"));

  assert.equal(row.isDeleted(), true);
  assert.equal(row.tombstone?.deleted, true);
  assert.deepEqual(row.tombstone?.deleted_ts, ts(2, "peer_a"));
  assert.deepEqual(row.values(), {});

  const resurrected = row.apply(op("b3", "peer_b", 3, "u1", "name", "Grace"));

  assert.equal(resurrected.isDeleted(), false);
  assert.deepEqual(resurrected.values(), { name: "Grace" });
});

test("MergeEngine exposes deterministic timestamp, field, and row merging", () => {
  const left = RowCRDT.empty("users", "u1")
    .apply(op("a1", "peer_a", 1, "u1", "name", "Ada"))
    .apply(op("a2", "peer_a", 2, "u1", "city", "London"));

  const right = RowCRDT.empty("users", "u1")
    .apply(op("b1", "peer_b", 1, "u1", "name", "Grace"))
    .apply(op("b2", "peer_b", 3, "u1", "age", 37));

  assert.equal(MergeEngine.compareTimestamps(ts(2, "peer_b"), ts(1, "peer_a")) > 0, true);
  assert.equal(MergeEngine.compareTimestamps(ts(2, "peer_a"), ts(2, "peer_b")) > 0, true);
  assert.deepEqual(Object.keys(Object.fromEntries(MergeEngine.mergeFields(left.cells, right.cells))), [
    "age",
    "city",
    "name",
  ]);
  assert.deepEqual(MergeEngine.mergeRows(left, right).values(), {
    age: 37,
    city: "London",
    name: "Ada",
  });
});

test("TableCRDT merge is commutative, associative, and idempotent", () => {
  const a = TableCRDT.empty("users").apply(op("a1", "peer_a", 1, "u1", "name", "Ada"));
  const b = TableCRDT.empty("users").apply(op("b1", "peer_b", 2, "u1", "name", "Grace"));
  const c = TableCRDT.empty("users").apply(op("c1", "peer_c", 1, "u2", "name", "Linus"));

  assert.equal(a.merge(b).tableHash, b.merge(a).tableHash);
  assert.equal(a.merge(b).merge(c).tableHash, a.merge(b.merge(c)).tableHash);
  assert.equal(a.merge(a).tableHash, a.tableHash);
});

test("OperationLog is immutable, deduplicated, mergeable, and compactable", () => {
  const first = new OperationLog().append(op("a1", "peer_a", 1, "u1", "name", "Ada"));
  const second = first.append(op("b2", "peer_b", 2, "u1", "city", "Paris"));
  const duplicate = second.append(op("a1", "peer_a", 1, "u1", "name", "Ada"));

  assert.equal(first.size, 1);
  assert.equal(second.size, 2);
  assert.equal(duplicate.size, 2);
  assert.throws(() => second.append(op("a1", "peer_a", 1, "u1", "name", "Different")));

  const merged = first.merge(new OperationLog([op("b2", "peer_b", 2, "u1", "city", "Paris")]));
  assert.equal(merged.size, 2);
  assert.equal(merged.compactAfter(ts(1, "peer_a")).size, 1);
});

test("MergeEngine converges from pairwise operation log exchange", () => {
  const peerA = new OperationLog()
    .append(op("a1", "peer_a", 1, "u1", "name", "Ada"))
    .append(op("a2", "peer_a", 2, "u1", "city", "London"));

  const peerB = new OperationLog()
    .append(op("b1", "peer_b", 1, "u2", "name", "Grace"))
    .append(op("b2", "peer_b", 3, "u1", "city", "Paris"));

  const syncedA = MergeEngine.mergeLogs(peerA, peerB);
  const syncedB = MergeEngine.mergeLogs(peerB, peerA);

  const tableA = MergeEngine.fromLog("users", syncedA);
  const tableB = MergeEngine.fromLog("users", syncedB);

  assert.equal(tableA.tableHash, tableB.tableHash);
  assert.deepEqual(tableA.get("u1")?.values(), { city: "Paris", name: "Ada" });
  assert.deepEqual(tableB.visibleRows().map((row) => row.pk), ["u1", "u2"]);
});
