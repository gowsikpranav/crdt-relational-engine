import { strict as assert } from "node:assert";
import { test } from "node:test";

import { FKManager } from "../constraints/FKManager.ts";
import { ReferentialQueries } from "../constraints/ReferentialQueries.ts";
import { MergeEngine } from "../crdt/MergeEngine.ts";
import { SyncManager } from "../sync/SyncManager.ts";
import type { ForeignKeySchema, LamportTimestamp, Operation, OperationField, PeerId, ScalarValue } from "../core/types.ts";

const USERS = "users";
const ORDERS = "orders";
const PEERS = ["A", "B", "C", "D"] as const;

const ORDERS_USER_FK: ForeignKeySchema = Object.freeze({
  name: "orders.user_id",
  table: ORDERS,
  columns: ["user_id"],
  parentTable: USERS,
  parentColumns: ["id"],
  onDelete: "restrict",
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
  table: string,
  pk: string,
  field: OperationField,
  value: ScalarValue,
  type: "set" | "delete" = "set",
): Operation {
  return Object.freeze({
    op_id: `${peerId}-${counter}-${sequence}-${table}-${pk}-${field}`,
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
    [USERS, MergeEngine.fromLog(USERS, peer.getOperationLog())],
    [ORDERS, MergeEngine.fromLog(ORDERS, peer.getOperationLog())],
  ]);
}

function fk(peer: SyncManager) {
  const allTables = tables(peer);
  return FKManager.evaluate(allTables.get(ORDERS)!, allTables, [ORDERS_USER_FK]);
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

function converge(seed: number, peers: readonly SyncManager[], rounds = 7): void {
  const random = new Random(seed);

  for (let round = 0; round < rounds; round += 1) {
    syncPairs(peers, random.shuffle(fullMeshPairs(peers.length)));
  }
}

function assertConverged(peers: readonly SyncManager[]): void {
  const fkHashes = peers.map((peer) => fk(peer).resultHash);
  const userHashes = peers.map((peer) => tables(peer).get(USERS)!.tableHash);
  const orderHashes = peers.map((peer) => tables(peer).get(ORDERS)!.tableHash);
  const logHashes = peers.map((peer) => peer.getOperationLog().hash());

  assert.equal(new Set(fkHashes).size, 1, fkHashes.join(", "));
  assert.equal(new Set(userHashes).size, 1, userHashes.join(", "));
  assert.equal(new Set(orderHashes).size, 1, orderHashes.join(", "));
  assert.equal(new Set(logHashes).size, 1, logHashes.join(", "));
}

test("FKManager TOMBSTONE: deleted user remains tombstone and order reference stays intact", () => {
  const a = new SyncManager("A");
  const b = new SyncManager("B");

  a.appendLocalOperation(op("A", 1, 1, USERS, "u1", "email", "alice@x.com"));
  a.sync_with(b);

  a.appendLocalOperation(op("A", 3, 2, USERS, "u1", "__tombstone__", null, "delete"));
  b.appendLocalOperation(op("B", 3, 3, ORDERS, "o1", "user_id", "u1"));
  b.appendLocalOperation(op("B", 4, 4, ORDERS, "o1", "total", 42));

  for (const [left, right] of [[a, b], [b, a], [a, b], [b, a]] as const) {
    left.sync_with(right);
  }

  assertConverged([a, b]);

  const result = fk(a);
  const metadata = result.metadata.get("o1")?.[0];

  assert.equal(result.policy, "TOMBSTONE");
  assert.equal(result.childRows.has("o1"), true);
  assert.equal(result.tombstonedParentRows.has("u1"), true);
  assert.equal(result.missingReferences.size, 0);
  assert.equal(metadata?.parentState, "tombstoned");
  assert.equal(metadata?.referenceIntact, true);
  assert.equal(metadata?.parentDeleted, true);
  assert.deepEqual(metadata?.parentDeletedTs, ts(3, "A"));
  assert.equal(tables(a).get(USERS)!.get("u1")?.tombstone?.deleted, true);
});

test("benchmark FK tombstone: A inserts parent, B syncs, B deletes parent, A inserts child", () => {
  const a = new SyncManager("A");
  const b = new SyncManager("B");

  a.appendLocalOperation(op("A", 1, 1, USERS, "u1", "email", "alice@x.com"));
  b.sync_with(a);

  b.appendLocalOperation(op("B", 3, 2, USERS, "u1", "__tombstone__", null, "delete"));
  a.appendLocalOperation(op("A", 3, 3, ORDERS, "o1", "user_id", "u1"));
  a.appendLocalOperation(op("A", 4, 4, ORDERS, "o1", "total", 42));

  for (const [left, right] of [[a, b], [b, a], [a, b], [b, a]] as const) {
    left.sync_with(right);
  }

  assertConverged([a, b]);

  for (const peer of [a, b]) {
    const result = fk(peer);
    const metadata = result.metadata.get("o1")?.[0];

    assert.equal(result.childRows.has("o1"), true);
    assert.equal(result.tombstonedParentRows.has("u1"), true);
    assert.equal(metadata?.parentRowId, "u1");
    assert.equal(metadata?.parentState, "tombstoned");
    assert.equal(metadata?.referenceIntact, true);
    assert.equal(tables(peer).get(USERS)!.get("u1")?.tombstone?.deleted, true);
    assert.deepEqual(tables(peer).get(USERS)!.get("u1")?.tombstone?.deleted_ts, ts(3, "B"));
  }
});

test("manual benchmark FK tombstone: C deletes u1 while A inserts o1 referencing u1", () => {
  const a = new SyncManager("A");
  const c = new SyncManager("C");

  a.appendLocalOperation(op("A", 1, 1, USERS, "u1", "email", "alice@x.com"));
  a.sync_with(c);

  c.appendLocalOperation(op("C", 3, 2, USERS, "u1", "__tombstone__", null, "delete"));
  a.appendLocalOperation(op("A", 3, 3, ORDERS, "o1", "user_id", "u1"));

  for (const [left, right] of [[a, c], [c, a], [a, c], [c, a]] as const) {
    left.sync_with(right);
  }

  assertConverged([a, c]);

  for (const peer of [a, c]) {
    const result = fk(peer);
    const user = tables(peer).get(USERS)!.get("u1");
    const order = tables(peer).get(ORDERS)!.get("o1");
    const metadata = result.metadata.get("o1")?.[0];

    assert.deepEqual(user?.tombstone && { deleted: user.tombstone.deleted }, { deleted: true });
    assert.deepEqual(order?.values(), { user_id: "u1" });
    assert.equal(result.childRows.has("o1"), true);
    assert.equal(result.tombstonedParentRows.has("u1"), true);
    assert.equal(metadata?.parentState, "tombstoned");
    assert.equal(metadata?.referenceIntact, true);
  }
});

test("referential queries keep child rows queryable and expose tombstoned parents explicitly", () => {
  const a = new SyncManager("A");
  const b = new SyncManager("B");

  a.appendLocalOperation(op("A", 1, 1, USERS, "u1", "email", "alice@x.com"));
  a.appendLocalOperation(op("A", 2, 2, USERS, "u1", "__tombstone__", null, "delete"));
  b.appendLocalOperation(op("B", 1, 3, ORDERS, "o1", "user_id", "u1"));
  a.sync_with(b);

  const result = fk(a);
  const orders = ReferentialQueries.selectChildren(result);
  const defaultParents = ReferentialQueries.selectReferencedParents(result);
  const explicitParents = ReferentialQueries.selectReferencedParents(result, { includeDeleted: true });
  const normalUsers = ReferentialQueries.selectRows(tables(a).get(USERS)!.rows.values());
  const usersIncludingDeleted = ReferentialQueries.selectRows(tables(a).get(USERS)!.rows.values(), { includeDeleted: true });

  assert.deepEqual(orders.map((row) => row.rowId), ["o1"]);
  assert.equal(orders[0].values.user_id, "u1");
  assert.deepEqual(defaultParents, []);
  assert.deepEqual(normalUsers, []);
  assert.deepEqual(usersIncludingDeleted.map((row) => row.rowId), ["u1"]);
  assert.deepEqual(explicitParents.map((row) => ({
    rowId: row.rowId,
    deleted: row.tombstone?.deleted,
    deleted_ts: row.tombstone?.deleted_ts,
  })), [
    { rowId: "u1", deleted: true, deleted_ts: ts(2, "A") },
  ]);
});

test("FKManager TOMBSTONE: recreated parent turns reference back to live without rewriting child", () => {
  const a = new SyncManager("A");
  const b = new SyncManager("B");

  a.appendLocalOperation(op("A", 1, 1, USERS, "u1", "email", "alice@x.com"));
  a.appendLocalOperation(op("A", 2, 2, USERS, "u1", "__tombstone__", null, "delete"));
  b.appendLocalOperation(op("B", 1, 3, ORDERS, "o1", "user_id", "u1"));
  a.sync_with(b);

  assert.equal(fk(a).metadata.get("o1")?.[0].parentState, "tombstoned");

  b.appendLocalOperation(op("B", 4, 4, USERS, "u1", "email", "alice-returned@x.com"));
  converge(7001, [a, b]);

  const result = fk(a);
  assert.equal(result.metadata.get("o1")?.[0].parentState, "live");
  assert.equal(result.childRows.has("o1"), true);
  assert.equal(result.liveParentRows.has("u1"), true);
  assert.equal(result.tombstonedParentRows.has("u1"), false);
  assert.equal(tables(a).get(ORDERS)!.get("o1")?.tombstone, undefined);
});

test("randomized TOMBSTONE FK partitions converge deterministically", () => {
  for (const seed of [8101, 8102, 8103, 8104]) {
    const random = new Random(seed);
    const peers = PEERS.map((peerId) => new SyncManager(peerId));

    peers[0].appendLocalOperation(op("A", 1, 1, USERS, "u1", "email", "alice@x.com"));
    peers[1].appendLocalOperation(op("B", 1, 2, USERS, "u2", "email", "bob@x.com"));
    syncPairs(peers, random.shuffle([[0, 1], [2, 3], [0, 2], [1, 3]] as const));

    peers[0].appendLocalOperation(op("A", 4, 3, USERS, "u1", "__tombstone__", null, "delete"));
    peers[1].appendLocalOperation(op("B", 4, 4, ORDERS, "o1", "user_id", "u1"));
    peers[2].appendLocalOperation(op("C", 4, 5, ORDERS, "o2", "user_id", "u2"));
    peers[3].appendLocalOperation(op("D", 4, 6, ORDERS, "o3", "user_id", random.pick(["u1", "u2"])));

    for (let cycle = 0; cycle < 5; cycle += 1) {
      syncPairs(peers, random.shuffle([[0, 1], [2, 3]] as const));
      peers[1].sync_with(peers[2]);
      syncPairs(peers, random.shuffle(fullMeshPairs(peers.length)));
    }

    assertConverged(peers);

    const result = fk(peers[0]);
    assert.equal(ReferentialQueries.selectChildren(result).length, 3);
    assert.equal(result.metadata.get("o1")?.[0].parentState, "tombstoned");
    assert.equal(result.metadata.get("o1")?.[0].referenceIntact, true);
    assert.equal(result.metadata.get("o2")?.[0].parentState, "live");
  }
});

test("TOMBSTONE FK sync ordering A-B-C equals C-A-B", () => {
  const build = () => {
    const peers = [new SyncManager("A"), new SyncManager("B"), new SyncManager("C")];

    peers[0].appendLocalOperation(op("A", 1, 1, USERS, "u1", "email", "alice@x.com"));
    peers[0].sync_with(peers[1]);
    peers[1].sync_with(peers[2]);

    peers[1].appendLocalOperation(op("B", 4, 2, USERS, "u1", "__tombstone__", null, "delete"));
    peers[0].appendLocalOperation(op("A", 4, 3, ORDERS, "o1", "user_id", "u1"));
    peers[2].appendLocalOperation(op("C", 4, 4, ORDERS, "o2", "user_id", "u1"));

    return peers;
  };
  const forward = build();
  const rotated = build();

  for (let repeat = 0; repeat < 4; repeat += 1) {
    forward[0].sync_with(forward[1]);
    forward[1].sync_with(forward[2]);
    rotated[2].sync_with(rotated[0]);
    rotated[0].sync_with(rotated[1]);
  }

  converge(9101, forward);
  converge(9101, rotated);

  assertConverged(forward);
  assertConverged(rotated);
  assert.equal(fk(forward[0]).resultHash, fk(rotated[0]).resultHash);
  assert.deepEqual(
    [...fk(forward[0]).metadata.entries()].map(([rowId, values]) => [
      rowId,
      values.map((metadata) => ({
        parentRowId: metadata.parentRowId,
        parentState: metadata.parentState,
        referenceIntact: metadata.referenceIntact,
      })),
    ]),
    [...fk(rotated[0]).metadata.entries()].map(([rowId, values]) => [
      rowId,
      values.map((metadata) => ({
        parentRowId: metadata.parentRowId,
        parentState: metadata.parentState,
        referenceIntact: metadata.referenceIntact,
      })),
    ]),
  );
});
