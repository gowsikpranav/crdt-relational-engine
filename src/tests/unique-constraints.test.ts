import { strict as assert } from "node:assert";
import { test } from "node:test";

import { MergeEngine } from "../crdt/MergeEngine.ts";
import { SyncManager } from "../sync/SyncManager.ts";
import { UniqueConstraintEngine } from "../constraints/UniqueConstraintEngine.ts";
import type { LamportTimestamp, Operation, OperationField, PeerId, ScalarValue } from "../core/types.ts";
import type { UniqueConstraint } from "../indexes/UniqueIndex.ts";

const USERS = "users";
const UNIQUE_EMAIL: UniqueConstraint = Object.freeze({
  name: "users.email",
  table: USERS,
  columns: ["email"],
});
const UNIQUE_USERNAME: UniqueConstraint = Object.freeze({
  name: "users.username",
  table: USERS,
  columns: ["username"],
});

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
    op_id: `${peerId}-${counter}-${pk}-${field}`,
    type,
    table: USERS,
    pk,
    field,
    value,
    ts: ts(counter, peerId),
    peer_id: peerId,
  });
}

function users(peer: SyncManager) {
  return MergeEngine.fromLog(USERS, peer.getOperationLog());
}

function unique(peer: SyncManager) {
  return UniqueConstraintEngine.evaluate(users(peer), [UNIQUE_EMAIL]);
}

test("A inserts email X and B inserts email X in random sync order; all replicas pick same winner", () => {
  const peers = [new SyncManager("A"), new SyncManager("B")];
  const orders = [
    [0, 1],
    [1, 0],
    [0, 1],
    [1, 0],
  ] as const;

  peers[0].appendLocalOperation(op("A", 1, "u1", "email", "x@example.com"));
  peers[1].appendLocalOperation(op("B", 1, "u2", "email", "x@example.com"));

  for (const [left, right] of orders) {
    peers[left].sync_with(peers[right]);
  }

  const results = peers.map(unique);
  const winners = results.map((result) => result.indexes[0].getByValues(["x@example.com"])?.winnerRowId);

  assert.deepEqual(winners, ["u1", "u1"]);
  assert.equal(results[0].resultHash, results[1].resultHash);
});

test("benchmark: A u1 and B u3 insert alice@x.com then repeated sync agrees on winner, loser, and hash", () => {
  const a = new SyncManager("A");
  const b = new SyncManager("B");

  a.appendLocalOperation(op("A", 1, "u1", "email", "alice@x.com"));
  b.appendLocalOperation(op("B", 1, "u3", "email", "alice@x.com"));

  for (const [left, right] of [[a, b], [b, a], [a, b], [b, a]] as const) {
    left.sync_with(right);
  }

  const resultA = unique(a);
  const resultB = unique(b);
  const entryA = resultA.indexes[0].getByValues(["alice@x.com"]);
  const entryB = resultB.indexes[0].getByValues(["alice@x.com"]);

  assert.equal(entryA?.winnerRowId, "u1");
  assert.equal(entryB?.winnerRowId, "u1");
  assert.deepEqual(entryA?.loserRowIds, ["u3"]);
  assert.deepEqual(entryB?.loserRowIds, ["u3"]);
  assert.equal(resultA.winners.has("u1"), true);
  assert.equal(resultA.losers.has("u3"), true);
  assert.equal(resultA.conflictMetadata.get("u3")?.loses_to, "u1");
  assert.equal(resultA.resultHash, resultB.resultHash);
  assert.equal(users(a).tableHash, users(b).tableHash);
});

test("users.email UNIQUE deterministically detects duplicates and chooses one winner", () => {
  const a = new SyncManager("A");
  const b = new SyncManager("B");

  a.appendLocalOperation(op("A", 1, "u1", "email", "same@example.com"));
  a.appendLocalOperation(op("A", 2, "u1", "name", "Alice"));
  b.appendLocalOperation(op("B", 1, "u2", "email", "same@example.com"));
  b.appendLocalOperation(op("B", 2, "u2", "name", "Bob"));

  a.sync_with(b);

  const resultA = unique(a);
  const resultB = unique(b);
  const entry = resultA.indexes[0].getByValues(["same@example.com"]);

  assert.equal(resultA.resultHash, resultB.resultHash);
  assert.equal(entry?.winnerRowId, "u1");
  assert.deepEqual(entry?.loserRowIds, ["u2"]);
  assert.deepEqual(entry?.conflicts.u2, {
    conflicted: true,
    conflict_reason: "duplicate_email",
    loses_to: "u1",
  });
  assert.deepEqual(resultA.conflictMetadata.get("u2"), {
    rowId: "u2",
    conflicted: true,
    conflict_reason: "duplicate_email",
    loses_to: "u1",
    constraint: "users.email",
    key: "[\"same@example.com\"]",
    keyHash: entry?.keyHash,
  });
  assert.equal(resultA.winners.has("u1"), true);
  assert.equal(resultA.losers.has("u2"), true);
  assert.equal(Object.hasOwn(resultA.rowDecisions.get("u1") ?? {}, "metadata"), false);
  assert.equal(Object.hasOwn(resultA.rowDecisions.get("u2") ?? {}, "metadata"), true);
});

test("unique winner uses lowest Lamport timestamp, then smaller peer id, then row id", () => {
  const lowerLamportWins = MergeEngine.applyOperations(USERS, [
    op("A", 5, "u1", "email", "low@example.com"),
    op("B", 2, "u2", "email", "low@example.com"),
  ]);
  const aWins = MergeEngine.applyOperations(USERS, [
    op("B", 1, "u2", "email", "tie@example.com"),
    op("A", 1, "u1", "email", "tie@example.com"),
  ]);
  const rowIdWins = MergeEngine.applyOperations(USERS, [
    op("A", 1, "u2", "email", "row@example.com"),
    op("A", 1, "u1", "email", "row@example.com"),
  ]);

  assert.equal(
    UniqueConstraintEngine.evaluate(lowerLamportWins, [UNIQUE_EMAIL]).indexes[0].getByValues(["low@example.com"])?.winnerRowId,
    "u2",
  );
  assert.equal(
    UniqueConstraintEngine.evaluate(aWins, [UNIQUE_EMAIL]).indexes[0].getByValues(["tie@example.com"])?.winnerRowId,
    "u1",
  );
  assert.equal(
    UniqueConstraintEngine.evaluate(rowIdWins, [UNIQUE_EMAIL]).indexes[0].getByValues(["row@example.com"])?.winnerRowId,
    "u1",
  );
});

test("unique constraint order is canonical and does not change hashes or decisions", () => {
  const table = MergeEngine.applyOperations(USERS, [
    op("A", 1, "u1", "email", "same@example.com"),
    op("A", 2, "u1", "username", "same_user"),
    op("B", 1, "u2", "email", "same@example.com"),
    op("B", 2, "u2", "username", "same_user"),
  ]);

  const emailThenUsername = UniqueConstraintEngine.evaluate(table, [UNIQUE_EMAIL, UNIQUE_USERNAME]);
  const usernameThenEmail = UniqueConstraintEngine.evaluate(table, [UNIQUE_USERNAME, UNIQUE_EMAIL]);

  assert.equal(emailThenUsername.resultHash, usernameThenEmail.resultHash);
  assert.deepEqual(
    emailThenUsername.indexes.map((index) => index.constraint.name),
    ["users.email", "users.username"],
  );
  assert.deepEqual(
    usernameThenEmail.indexes.map((index) => index.constraint.name),
    ["users.email", "users.username"],
  );
  assert.deepEqual(emailThenUsername.rowDecisions.get("u2"), usernameThenEmail.rowDecisions.get("u2"));
  assert.deepEqual(emailThenUsername.conflictMetadata.get("u2"), usernameThenEmail.conflictMetadata.get("u2"));
});

test("unique losers are recoverable when winner is deleted", () => {
  const a = new SyncManager("A");
  const b = new SyncManager("B");

  a.appendLocalOperation(op("A", 1, "u1", "email", "same@example.com"));
  b.appendLocalOperation(op("B", 1, "u2", "email", "same@example.com"));
  a.sync_with(b);

  assert.equal(unique(a).losers.has("u2"), true);

  a.appendLocalOperation(op("A", 3, "u1", "__tombstone__", null, "delete"));
  a.sync_with(b);

  const afterDelete = unique(b);
  const entry = afterDelete.indexes[0].getByValues(["same@example.com"]);

  assert.equal(entry?.winnerRowId, "u2");
  assert.deepEqual(entry?.loserRowIds, []);
  assert.equal(afterDelete.winners.has("u2"), true);
  assert.equal(afterDelete.losers.has("u2"), false);
});

test("unique losers recover when the winner changes key", () => {
  const a = new SyncManager("A");
  const b = new SyncManager("B");

  a.appendLocalOperation(op("A", 1, "u1", "email", "same@example.com"));
  b.appendLocalOperation(op("B", 1, "u2", "email", "same@example.com"));
  a.sync_with(b);

  a.appendLocalOperation(op("A", 3, "u1", "email", "alice@example.com"));
  a.sync_with(b);

  const result = unique(b);

  assert.equal(result.indexes[0].getByValues(["alice@example.com"])?.winnerRowId, "u1");
  assert.equal(result.indexes[0].getByValues(["same@example.com"])?.winnerRowId, "u2");
  assert.equal(result.losers.size, 0);
});

test("unique arbitration converges across random sync order", () => {
  const peers = [new SyncManager("A"), new SyncManager("B"), new SyncManager("C")];

  peers[0].appendLocalOperation(op("A", 1, "u1", "email", "same@example.com"));
  peers[1].appendLocalOperation(op("B", 1, "u2", "email", "same@example.com"));
  peers[2].appendLocalOperation(op("C", 1, "u3", "email", "same@example.com"));

  peers[1].sync_with(peers[2]);
  peers[0].sync_with(peers[2]);
  peers[0].sync_with(peers[1]);

  const hashes = peers.map((peer) => unique(peer).resultHash);

  assert.equal(new Set(hashes).size, 1);
  assert.equal(unique(peers[0]).indexes[0].getByValues(["same@example.com"])?.winnerRowId, "u1");
  assert.deepEqual(unique(peers[0]).indexes[0].getByValues(["same@example.com"])?.loserRowIds, ["u2", "u3"]);
});

test("randomized duplicate email conflicts converge to identical arbitration metadata", () => {
  const peers = [new SyncManager("A"), new SyncManager("B"), new SyncManager("C"), new SyncManager("D")];

  peers[0].appendLocalOperation(op("A", 4, "u1", "email", "dupe@example.com"));
  peers[1].appendLocalOperation(op("B", 2, "u2", "email", "dupe@example.com"));
  peers[2].appendLocalOperation(op("C", 3, "u3", "email", "dupe@example.com"));
  peers[3].appendLocalOperation(op("D", 2, "u4", "email", "dupe@example.com"));

  peers[3].sync_with(peers[1]);
  peers[0].sync_with(peers[2]);
  peers[1].sync_with(peers[2]);
  peers[0].sync_with(peers[3]);
  peers[2].sync_with(peers[3]);
  peers[0].sync_with(peers[1]);

  const results = peers.map(unique);
  const hashes = results.map((result) => result.resultHash);

  assert.equal(new Set(hashes).size, 1);
  assert.equal(results[0].indexes[0].getByValues(["dupe@example.com"])?.winnerRowId, "u2");
  assert.deepEqual(
    [...results[0].conflictMetadata.values()].map((metadata) => ({
      rowId: metadata.rowId,
      conflicted: metadata.conflicted,
      conflict_reason: metadata.conflict_reason,
      loses_to: metadata.loses_to,
    })).sort((left, right) => left.rowId.localeCompare(right.rowId)),
    [
      { rowId: "u1", conflicted: true, conflict_reason: "duplicate_email", loses_to: "u2" },
      { rowId: "u3", conflicted: true, conflict_reason: "duplicate_email", loses_to: "u2" },
      { rowId: "u4", conflicted: true, conflict_reason: "duplicate_email", loses_to: "u2" },
    ],
  );
});
