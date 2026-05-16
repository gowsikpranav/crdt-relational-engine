import { strict as assert } from "node:assert";
import { test } from "node:test";

import { MergeEngine } from "../crdt/MergeEngine.ts";
import { UniqueConstraintEngine, type UniqueConstraintResult } from "../constraints/UniqueConstraintEngine.ts";
import { SyncManager } from "../sync/SyncManager.ts";
import type { LamportTimestamp, Operation, OperationField, PeerId, RowId, ScalarValue } from "../core/types.ts";
import type { UniqueConstraint, UniqueIndexEntry } from "../indexes/UniqueIndex.ts";

const TABLE = "random_unique_users";
const UNIQUE_EMAIL: UniqueConstraint = Object.freeze({
  name: "random_unique_users.email",
  table: TABLE,
  columns: ["email"],
});
const PEER_IDS = ["A", "B", "C", "D", "E"] as const;
const UNIQUE_VALUES = [
  "alpha@example.com",
  "bravo@example.com",
  "charlie@example.com",
  "delta@example.com",
] as const;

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

interface GeneratedScenario {
  readonly peers: readonly SyncManager[];
  readonly rowsByUniqueValue: ReadonlyMap<string, readonly RowId[]>;
  readonly counters: Map<PeerId, number>;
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
    op_id: `${peerId}-${counter}-${sequence}-${pk}-${field}`,
    type,
    table: TABLE,
    pk,
    field,
    value,
    ts: ts(counter, peerId),
    peer_id: peerId,
  });
}

function nextCounter(counters: Map<PeerId, number>, peerId: PeerId): number {
  const counter = (counters.get(peerId) ?? 0) + 1;
  counters.set(peerId, counter);
  return counter;
}

function generateConcurrentDuplicateInserts(seed: number): GeneratedScenario {
  const random = new Random(seed);
  const peers = PEER_IDS.map((peerId) => new SyncManager(peerId));
  const counters = new Map<PeerId, number>();
  const rowsByUniqueValue = new Map<string, readonly RowId[]>();
  let sequence = 0;

  for (const peer of peers) {
    counters.set(peer.peerId, 0);
  }

  for (let valueIndex = 0; valueIndex < UNIQUE_VALUES.length; valueIndex += 1) {
    const uniqueValue = UNIQUE_VALUES[valueIndex];
    const duplicateCount = 2 + random.int(PEER_IDS.length - 1);
    const peerIndexes = random.shuffle(peers.map((_, index) => index)).slice(0, duplicateCount);
    const rowIds: RowId[] = [];

    for (const peerIndex of peerIndexes) {
      const peer = peers[peerIndex];
      const rowId = `row_${valueIndex}_${peer.peerId}`;
      rowIds.push(rowId);

      peer.appendLocalOperation(op(
        peer.peerId,
        nextCounter(counters, peer.peerId),
        sequence++,
        rowId,
        "email",
        uniqueValue,
      ));
      peer.appendLocalOperation(op(
        peer.peerId,
        nextCounter(counters, peer.peerId),
        sequence++,
        rowId,
        "name",
        `User ${rowId}`,
      ));
    }

    rowsByUniqueValue.set(uniqueValue, Object.freeze(rowIds.sort()));
  }

  return {
    peers: Object.freeze(peers),
    rowsByUniqueValue,
    counters,
  };
}

function table(peer: SyncManager) {
  return MergeEngine.fromLog(TABLE, peer.getOperationLog());
}

function unique(peer: SyncManager): UniqueConstraintResult {
  return UniqueConstraintEngine.evaluate(table(peer), [UNIQUE_EMAIL]);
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

function syncPairs(peers: readonly SyncManager[], pairs: readonly (readonly [number, number])[]): boolean {
  let changed = false;

  for (const [left, right] of pairs) {
    changed = peers[left].sync_with(peers[right]).changed || changed;
  }

  return changed;
}

function convergeRandomly(seed: number, peers: readonly SyncManager[], rounds = 7): void {
  const random = new Random(seed);

  for (let round = 0; round < rounds; round += 1) {
    syncPairs(peers, random.shuffle(fullMeshPairs(peers.length)));
  }
}

function healPartitions(seed: number, peers: readonly SyncManager[], cycles = 3): void {
  const random = new Random(seed);

  for (let cycle = 0; cycle < cycles; cycle += 1) {
    syncPairs(peers, random.shuffle([[0, 1], [2, 3], [3, 4]] as const));
    peers[1].sync_with(peers[2]);
    syncPairs(peers, random.shuffle(fullMeshPairs(peers.length)));
  }
}

function assertAllReplicasAgree(peers: readonly SyncManager[]): readonly UniqueConstraintResult[] {
  const results = peers.map(unique);
  const resultHashes = results.map((result) => result.resultHash);
  const tableHashes = peers.map((peer) => table(peer).tableHash);
  const logHashes = peers.map((peer) => peer.getOperationLog().hash());

  assert.equal(new Set(resultHashes).size, 1, resultHashes.join(", "));
  assert.equal(new Set(tableHashes).size, 1, tableHashes.join(", "));
  assert.equal(new Set(logHashes).size, 1, logHashes.join(", "));

  return results;
}

function assertUniqueValueInvariant(
  result: UniqueConstraintResult,
  rowsByUniqueValue: ReadonlyMap<string, readonly RowId[]>,
): void {
  const index = result.indexes[0];

  for (const [uniqueValue, originalRows] of rowsByUniqueValue.entries()) {
    const entry = index.getByValues([uniqueValue]);

    if (!entry) {
      assert.equal(originalRows.every((rowId) => result.rowDecisions.has(rowId) === false), true);
      continue;
    }

    assert.equal(entry.candidateRowIds.includes(entry.winnerRowId), true);
    assert.equal(entry.loserRowIds.includes(entry.winnerRowId), false);
    assert.equal(entry.loserRowIds.length, entry.candidateRowIds.length - 1);
    assert.equal(entry.candidateRowIds.filter((rowId) => rowId === entry.winnerRowId).length, 1);
    assert.equal(result.winners.has(entry.winnerRowId), true);

    for (const loserRowId of entry.loserRowIds) {
      assert.equal(result.losers.has(loserRowId), true);
      assert.equal(result.conflictMetadata.get(loserRowId)?.loses_to, entry.winnerRowId);
      assert.equal(result.rowDecisions.get(loserRowId)?.conflict, true);
    }
  }
}

function uniqueSignature(result: UniqueConstraintResult): readonly unknown[] {
  return Array.from(result.indexes[0].entries.entries())
    .map(([key, entry]) => ({
      key,
      winnerRowId: entry.winnerRowId,
      loserRowIds: entry.loserRowIds,
      candidateRowIds: entry.candidateRowIds,
      conflicts: entry.conflicts,
    }));
}

function currentEntries(result: UniqueConstraintResult): readonly UniqueIndexEntry[] {
  return Array.from(result.indexes[0].entries.values());
}

test("randomized concurrent duplicate inserts converge to one winner per unique value", () => {
  for (const seed of [1001, 1002, 1003, 1004]) {
    const scenario = generateConcurrentDuplicateInserts(seed);

    convergeRandomly(seed + 10, scenario.peers);

    const results = assertAllReplicasAgree(scenario.peers);
    for (const result of results) {
      assertUniqueValueInvariant(result, scenario.rowsByUniqueValue);
    }
  }
});

test("randomized unique conflicts produce identical winners across sync orderings", () => {
  for (const seed of [211, 322, 433]) {
    const first = generateConcurrentDuplicateInserts(seed);
    const second = generateConcurrentDuplicateInserts(seed);

    convergeRandomly(seed + 1, first.peers);
    convergeRandomly(seed + 999, second.peers);

    const firstResult = assertAllReplicasAgree(first.peers)[0];
    const secondResult = assertAllReplicasAgree(second.peers)[0];

    assert.deepEqual(uniqueSignature(firstResult), uniqueSignature(secondResult));
    assert.equal(firstResult.resultHash, secondResult.resultHash);
  }
});

test("randomized repeated unique-conflict sync is idempotent", () => {
  for (const seed of [515, 616, 717]) {
    const scenario = generateConcurrentDuplicateInserts(seed);

    convergeRandomly(seed + 20, scenario.peers);
    const beforeResults = scenario.peers.map(unique);
    const beforeResultHashes = beforeResults.map((result) => result.resultHash);
    const beforeTableHashes = scenario.peers.map((peer) => table(peer).tableHash);
    const beforeLogHashes = scenario.peers.map((peer) => peer.getOperationLog().hash());

    for (let repeat = 0; repeat < 4; repeat += 1) {
      assert.equal(syncPairs(scenario.peers, fullMeshPairs(scenario.peers.length)), false);
    }

    assert.deepEqual(scenario.peers.map((peer) => unique(peer).resultHash), beforeResultHashes);
    assert.deepEqual(scenario.peers.map((peer) => table(peer).tableHash), beforeTableHashes);
    assert.deepEqual(scenario.peers.map((peer) => peer.getOperationLog().hash()), beforeLogHashes);
  }
});

test("randomized partition healing agrees on winners and keeps losers recoverable", () => {
  for (const seed of [808, 909, 10010]) {
    const scenario = generateConcurrentDuplicateInserts(seed);

    healPartitions(seed + 30, scenario.peers);

    const healed = assertAllReplicasAgree(scenario.peers)[0];
    assertUniqueValueInvariant(healed, scenario.rowsByUniqueValue);

    const originalEntries = currentEntries(healed)
      .filter((entry) => entry.loserRowIds.length > 0)
      .map((entry) => ({
        values: entry.values,
        oldWinner: entry.winnerRowId,
        oldLosers: entry.loserRowIds,
      }));

    let sequence = 10_000;
    let deleteCounter = Math.max(...scenario.counters.values()) + 1;
    for (const entry of originalEntries) {
      const deletingPeer = scenario.peers[sequence % scenario.peers.length];
      scenario.counters.set(deletingPeer.peerId, deleteCounter);
      deletingPeer.appendLocalOperation(op(
        deletingPeer.peerId,
        deleteCounter,
        sequence++,
        entry.oldWinner,
        "__tombstone__",
        null,
        "delete",
      ));
      deleteCounter += 1;
    }

    convergeRandomly(seed + 40, scenario.peers);

    const recovered = assertAllReplicasAgree(scenario.peers)[0];
    for (const entry of originalEntries) {
      const recoveredEntry = recovered.indexes[0].getByValues(entry.values);

      assert.equal(recovered.rowDecisions.has(entry.oldWinner), false);
      assert.notEqual(recoveredEntry?.winnerRowId, entry.oldWinner);

      if (recoveredEntry) {
        assert.equal(entry.oldLosers.includes(recoveredEntry.winnerRowId), true);
        assert.equal(recovered.winners.has(recoveredEntry.winnerRowId), true);
      }
    }
  }
});
