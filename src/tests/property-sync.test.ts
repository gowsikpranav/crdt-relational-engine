import { strict as assert } from "node:assert";
import { test } from "node:test";

import { MergeEngine } from "../crdt/MergeEngine.ts";
import { SyncManager } from "../sync/SyncManager.ts";
import type { LamportTimestamp, Operation, OperationField, PeerId, ScalarValue } from "../core/types.ts";

const TABLE = "property_users";
const PEER_IDS = ["A", "B", "C", "D", "E"] as const;
const ROW_IDS = ["u1", "u2", "u3", "u4", "u5", "u6"] as const;
const FIELDS = ["name", "email", "city", "status"] as const;
const VALUES: readonly ScalarValue[] = [
  null,
  "Ada",
  "Grace",
  "Linus",
  "Paris",
  "Rome",
  "ready",
  "blocked",
  1,
  2,
  true,
  false,
];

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

  chance(probability: number): boolean {
    return this.next() < probability;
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
  index: number,
  pk: string,
  field: OperationField,
  value: ScalarValue,
  type: "set" | "delete" = "set",
): Operation {
  return Object.freeze({
    op_id: `${peerId}-${counter}-${index}`,
    type,
    table: TABLE,
    pk,
    field,
    value,
    ts: ts(counter, peerId),
    peer_id: peerId,
  });
}

function newPeers(): SyncManager[] {
  return PEER_IDS.map((peerId) => new SyncManager(peerId));
}

function generateOfflineOperations(seed: number, peers: readonly SyncManager[], operationCount: number): void {
  const random = new Random(seed);
  const counters = new Map<PeerId, number>();

  for (const peer of peers) {
    counters.set(peer.peerId, 0);
  }

  for (let index = 0; index < operationCount; index += 1) {
    const peer = random.pick(peers);
    const counter = (counters.get(peer.peerId) ?? 0) + 1;
    counters.set(peer.peerId, counter);

    const isDelete = random.chance(0.12);
    peer.appendLocalOperation(op(
      peer.peerId,
      counter,
      index,
      random.pick(ROW_IDS),
      isDelete ? "__tombstone__" : random.pick(FIELDS),
      isDelete ? null : random.pick(VALUES),
      isDelete ? "delete" : "set",
    ));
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

function snapshotHashes(peers: readonly SyncManager[]): readonly string[] {
  return peers.map((peer) => MergeEngine.fromLog(TABLE, peer.getOperationLog()).tableHash);
}

function assertIdenticalSnapshotHashes(peers: readonly SyncManager[]): void {
  const hashes = snapshotHashes(peers);
  assert.equal(new Set(hashes).size, 1, hashes.join(", "));
}

test("property: randomized offline writes eventually converge", () => {
  for (const seed of [101, 202, 303, 404, 505]) {
    const peers = newPeers();

    generateOfflineOperations(seed, peers, 120);
    converge(seed + 1, peers);

    assertIdenticalSnapshotHashes(peers);
  }
});

test("property: sync commutativity gives same final snapshot hash", () => {
  for (const seed of [611, 722, 833]) {
    const forward = newPeers();
    const reverse = newPeers();

    generateOfflineOperations(seed, forward, 90);
    generateOfflineOperations(seed, reverse, 90);

    for (let round = 0; round < 5; round += 1) {
      syncPairs(forward, fullMeshPairs(forward.length));
      syncPairs(reverse, [...fullMeshPairs(reverse.length)].reverse());
    }

    assertIdenticalSnapshotHashes(forward);
    assertIdenticalSnapshotHashes(reverse);
    assert.equal(snapshotHashes(forward)[0], snapshotHashes(reverse)[0]);
  }
});

test("property: sync idempotence preserves snapshot hashes after convergence", () => {
  for (const seed of [9001, 9002, 9003]) {
    const peers = newPeers();

    generateOfflineOperations(seed, peers, 100);
    converge(seed + 10, peers);

    const beforeSnapshots = snapshotHashes(peers);
    const beforeLogs = peers.map((peer) => peer.getOperationLog().hash());

    for (let repeat = 0; repeat < 4; repeat += 1) {
      const results = fullMeshPairs(peers.length).map(([left, right]) => peers[left].sync_with(peers[right]));
      assert.equal(results.every((result) => result.changed === false), true);
    }

    assert.deepEqual(snapshotHashes(peers), beforeSnapshots);
    assert.deepEqual(peers.map((peer) => peer.getOperationLog().hash()), beforeLogs);
  }
});

test("property: repeated partition healing converges", () => {
  for (const seed of [1234, 2345, 3456]) {
    const peers = newPeers();
    const random = new Random(seed);

    generateOfflineOperations(seed, peers, 80);

    for (let cycle = 0; cycle < 4; cycle += 1) {
      // Two isolated partitions, then a narrow bridge, then a full heal.
      syncPairs(peers, random.shuffle([[0, 1], [2, 3]] as const));
      peers[1].sync_with(peers[2]);
      syncPairs(peers, random.shuffle(fullMeshPairs(peers.length)));
    }

    assertIdenticalSnapshotHashes(peers);
  }
});

test("property: random operation ordering still converges to identical snapshots", () => {
  for (const seed of [77, 88, 99]) {
    const peers = newPeers();
    const random = new Random(seed);
    const operations: Operation[] = [];

    for (let peerIndex = 0; peerIndex < PEER_IDS.length; peerIndex += 1) {
      const peerId = PEER_IDS[peerIndex];

      for (let counter = 1; counter <= 18; counter += 1) {
        operations.push(op(
          peerId,
          counter,
          peerIndex * 100 + counter,
          random.pick(ROW_IDS),
          random.pick(FIELDS),
          random.pick(VALUES),
        ));
      }
    }

    for (const operation of random.shuffle(operations)) {
      random.pick(peers).apply_remote_ops([operation]);
    }

    converge(seed + 100, peers, 8);
    assertIdenticalSnapshotHashes(peers);
  }
});

