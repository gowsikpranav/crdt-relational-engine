import { createHash } from "node:crypto";
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { LWWRegister } from "../crdt/LWWRegister.ts";
import { MergeEngine } from "../crdt/MergeEngine.ts";
import { RowCRDT } from "../crdt/RowCRDT.ts";
import { TableCRDT } from "../crdt/TableCRDT.ts";
import { CanonicalSerializer } from "../hash/CanonicalSerializer.ts";
import { HashEngine } from "../hash/HashEngine.ts";
import { SnapshotBuilder } from "../hash/SnapshotBuilder.ts";
import { StableSorter } from "../hash/StableSorter.ts";
import { SyncManager } from "../sync/SyncManager.ts";
import type { LamportTimestamp, Operation, OperationField, PeerId, ScalarValue } from "../core/types.ts";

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

function rowWithFieldOrder(pk: string, fields: readonly (readonly [string, LWWRegister])[]): RowCRDT {
  return new RowCRDT("users", pk, new Map(fields));
}

function usersWithRowOrder(rows: readonly RowCRDT[]): TableCRDT {
  return new TableCRDT("users", new Map(rows.map((row) => [row.pk, row])));
}

function snapshotFromLog(peer: SyncManager) {
  return SnapshotBuilder.build([
    MergeEngine.fromLog("orders", peer.getOperationLog()),
    MergeEngine.fromLog("users", peer.getOperationLog()),
  ]);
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

test("snapshot hashing uses SHA256 over canonical serialized state", () => {
  const users = MergeEngine.applyOperations("users", [
    op("A", 1, "users", "u1", "email", "alice@x.com"),
    op("A", 2, "users", "u1", "name", "Alice"),
  ]);
  const snapshot = SnapshotBuilder.build([users]);
  const expected = createHash("sha256").update(snapshot.canonicalJson, "utf8").digest("hex");

  assert.equal(snapshot.hash, expected);
  assert.equal(snapshot.hash.length, 64);
  assert.match(snapshot.hash, /^[0-9a-f]{64}$/);
  assert.equal(snapshot.hash, HashEngine.hashCanonical(snapshot.state as never));
});

test("canonical serialization sorts object keys and is repeatable", () => {
  const left = CanonicalSerializer.serialize({
    z: 1,
    a: {
      y: true,
      b: "value",
    },
  });
  const right = CanonicalSerializer.serialize({
    a: {
      b: "value",
      y: true,
    },
    z: 1,
  });

  assert.equal(left, right);
  assert.equal(left, "{\"a\":{\"b\":\"value\",\"y\":true},\"z\":1}");
  assert.equal(CanonicalSerializer.serialize({ z: 1, a: 2 }), CanonicalSerializer.serialize({ a: 2, z: 1 }));
});

test("snapshot hashing ignores table, row, and field insertion order", () => {
  const email = LWWRegister.fromOperation(op("A", 1, "users", "u1", "email", "alice@x.com"));
  const name = LWWRegister.fromOperation(op("A", 2, "users", "u1", "name", "Alice"));
  const city = LWWRegister.fromOperation(op("B", 1, "users", "u2", "city", "Paris"));
  const status = LWWRegister.fromOperation(op("B", 2, "users", "u2", "status", "ready"));
  const first = usersWithRowOrder([
    rowWithFieldOrder("u1", [["email", email], ["name", name]]),
    rowWithFieldOrder("u2", [["city", city], ["status", status]]),
  ]);
  const second = usersWithRowOrder([
    rowWithFieldOrder("u2", [["status", status], ["city", city]]),
    rowWithFieldOrder("u1", [["name", name], ["email", email]]),
  ]);
  const orders = MergeEngine.applyOperations("orders", [
    op("C", 1, "orders", "o1", "user_id", "u1"),
  ]);

  assert.equal(SnapshotBuilder.build([first, orders]).hash, SnapshotBuilder.build([orders, second]).hash);
  assert.equal(SnapshotBuilder.build([first, orders]).canonicalJson, SnapshotBuilder.build([orders, second]).canonicalJson);
});

test("same logical state with different operation order produces identical snapshot hashes", () => {
  const operations = [
    op("A", 1, "users", "u1", "email", "alice@x.com"),
    op("A", 2, "users", "u1", "name", "Alice"),
    op("B", 1, "orders", "o1", "user_id", "u1"),
    op("B", 2, "orders", "o1", "total", 42),
  ];
  const forwardUsers = MergeEngine.applyOperations("users", operations);
  const forwardOrders = MergeEngine.applyOperations("orders", operations);
  const reverseUsers = MergeEngine.applyOperations("users", [...operations].reverse());
  const reverseOrders = MergeEngine.applyOperations("orders", [...operations].reverse());
  const forward = SnapshotBuilder.build([forwardUsers, forwardOrders]);
  const reverse = SnapshotBuilder.build([reverseOrders, reverseUsers]);

  assert.equal(forward.hash, reverse.hash);
  assert.equal(forward.canonicalJson, reverse.canonicalJson);
});

test("randomized snapshot ordering produces bit-identical hashes", () => {
  const random = new Random(20260516);
  const operations = [
    op("A", 1, "users", "u1", "email", "alice@x.com"),
    op("B", 1, "users", "u2", "email", "bob@x.com"),
    op("A", 2, "orders", "o1", "user_id", "u1"),
    op("C", 1, "orders", "o2", "user_id", "u2"),
    op("B", 2, "orders", "o1", "total", 7),
    op("C", 2, "users", "u3", "email", "carol@x.com"),
  ];
  const hashes = new Set<string>();
  const json = new Set<string>();

  for (let trial = 0; trial < 25; trial += 1) {
    const shuffled = random.shuffle(operations);
    const users = MergeEngine.applyOperations("users", shuffled);
    const orders = MergeEngine.applyOperations("orders", shuffled);
    const tables = random.shuffle([users, orders]);
    const snapshot = SnapshotBuilder.build(tables);

    hashes.add(snapshot.hash);
    json.add(snapshot.canonicalJson);
  }

  assert.equal(hashes.size, 1);
  assert.equal(json.size, 1);
});

test("repeated snapshot serialization is idempotent", () => {
  const users = MergeEngine.applyOperations("users", [
    op("A", 1, "users", "u1", "email", "alice@x.com"),
    op("A", 2, "users", "u1", "__tombstone__", null, "delete"),
  ]);
  const first = SnapshotBuilder.build([users]);
  const second = SnapshotBuilder.build([users]);
  const third = SnapshotBuilder.build(StableSorter.tables([users]));

  assert.deepEqual(second, first);
  assert.deepEqual(third, first);
});

test("randomized determinism: operation order, sync order, serialization, and hashing are stable", () => {
  for (const seed of [3101, 3102, 3103, 3104]) {
    const random = new Random(seed);
    const operations = [
      op("A", 1, "users", "u1", "email", "alice@x.com"),
      op("A", 2, "users", "u1", "name", "Alice"),
      op("B", 1, "users", "u2", "email", "bob@x.com"),
      op("B", 2, "orders", "o1", "user_id", "u1"),
      op("C", 1, "orders", "o1", "total", 42),
      op("C", 2, "orders", "o2", "user_id", "u2"),
      op("D", 1, "orders", "o2", "total", 99),
      op("D", 2, "users", "u3", "email", "carol@x.com"),
    ];
    const directHashes = new Set<string>();
    const directSerializations = new Set<string>();

    for (let trial = 0; trial < 20; trial += 1) {
      const shuffled = random.shuffle(operations);
      const snapshot = SnapshotBuilder.build(random.shuffle([
        MergeEngine.applyOperations("users", shuffled),
        MergeEngine.applyOperations("orders", shuffled),
      ]));

      directHashes.add(snapshot.hash);
      directSerializations.add(snapshot.canonicalJson);
    }

    assert.equal(directHashes.size, 1);
    assert.equal(directSerializations.size, 1);

    const peers = ["A", "B", "C", "D"].map((peerId) => new SyncManager(peerId));
    for (const operation of random.shuffle(operations)) {
      peers[["A", "B", "C", "D"].indexOf(operation.peer_id)].appendLocalOperation(operation);
    }

    for (let round = 0; round < 7; round += 1) {
      syncPairs(peers, random.shuffle(fullMeshPairs(peers.length)));
    }

    const snapshots = peers.map(snapshotFromLog);
    assert.equal(new Set(snapshots.map((snapshot) => snapshot.hash)).size, 1);
    assert.equal(new Set(snapshots.map((snapshot) => snapshot.canonicalJson)).size, 1);

    const repeatedHashes = new Set<string>();
    const repeatedSerializations = new Set<string>();
    for (let repeat = 0; repeat < 10; repeat += 1) {
      const snapshot = snapshotFromLog(peers[repeat % peers.length]);
      repeatedHashes.add(snapshot.hash);
      repeatedSerializations.add(snapshot.canonicalJson);
      assert.equal(HashEngine.sha256(snapshot.canonicalJson), snapshot.hash);
    }

    assert.equal(repeatedHashes.size, 1);
    assert.equal(repeatedSerializations.size, 1);
  }
});

test("manual benchmark: same operations with A-B B-C A-C equals C-A A-B B-C snapshot hash", () => {
  const build = () => {
    const peers = [new SyncManager("A"), new SyncManager("B"), new SyncManager("C")];

    peers[0].appendLocalOperation(op("A", 1, "users", "u1", "email", "alice@x.com"));
    peers[0].appendLocalOperation(op("A", 2, "orders", "o1", "user_id", "u1"));
    peers[1].appendLocalOperation(op("B", 1, "users", "u2", "email", "bob@x.com"));
    peers[1].appendLocalOperation(op("B", 2, "orders", "o2", "user_id", "u2"));
    peers[2].appendLocalOperation(op("C", 1, "orders", "o1", "total", 42));

    return peers;
  };
  const run1 = build();
  const run2 = build();

  for (let repeat = 0; repeat < 4; repeat += 1) {
    run1[0].sync_with(run1[1]);
    run1[1].sync_with(run1[2]);
    run1[0].sync_with(run1[2]);

    run2[2].sync_with(run2[0]);
    run2[0].sync_with(run2[1]);
    run2[1].sync_with(run2[2]);
  }

  const run1Snapshot = snapshotFromLog(run1[0]);
  const run2Snapshot = snapshotFromLog(run2[0]);

  assert.equal(new Set(run1.map((peer) => snapshotFromLog(peer).hash)).size, 1);
  assert.equal(new Set(run2.map((peer) => snapshotFromLog(peer).hash)).size, 1);
  assert.equal(run1Snapshot.hash, run2Snapshot.hash);
  assert.equal(run1Snapshot.canonicalJson, run2Snapshot.canonicalJson);
});
