import type { Operation, PeerId } from "../core/types.ts";
import { stableHash } from "../core/canonical.ts";

export type VersionSummary = Readonly<Record<PeerId, number>>;

export class PeerState {
  readonly peerId: PeerId;
  private readonly localCounters: Map<PeerId, Set<number>>;
  private readonly peerKnowledge: Map<PeerId, VersionSummary>;

  constructor(peerId: PeerId, initialSummary: VersionSummary = {}) {
    this.peerId = peerId;
    this.localCounters = new Map();
    this.peerKnowledge = new Map();

    for (const [writerId, counter] of Object.entries(initialSummary)) {
      for (let current = 1; current <= counter; current += 1) {
        this.observeWriterCounter(writerId, current);
      }
    }
  }

  observeOperation(operation: Operation): void {
    this.observeWriterCounter(operation.peer_id, operation.ts.counter);
  }

  observeOperations(operations: readonly Operation[]): void {
    for (const operation of operations) {
      this.observeOperation(operation);
    }
  }

  observeWriterCounter(writerId: PeerId, counter: number): void {
    const counters = this.localCounters.get(writerId) ?? new Set<number>();

    counters.add(counter);
    this.localCounters.set(writerId, counters);
  }

  rememberPeerSummary(peerId: PeerId, summary: VersionSummary): void {
    this.peerKnowledge.set(peerId, normalizeSummary(summary));
  }

  getVersionSummary(): VersionSummary {
    const summary: Record<PeerId, number> = {};

    for (const [writerId, counters] of this.localCounters.entries()) {
      const contiguous = highestContiguousCounter(counters);

      if (contiguous > 0) {
        summary[writerId] = contiguous;
      }
    }

    return normalizeSummary(summary);
  }

  getKnownPeerSummary(peerId: PeerId): VersionSummary {
    return this.peerKnowledge.get(peerId) ?? {};
  }

  getPeerVersionSummaries(): Readonly<Record<PeerId, VersionSummary>> {
    const summaries: Record<PeerId, VersionSummary> = {};

    for (const [peerId, summary] of [...this.peerKnowledge.entries()].sort(([left], [right]) => left.localeCompare(right))) {
      summaries[peerId] = summary;
    }

    return Object.freeze(summaries);
  }

  summaryHash(): string {
    return stableHash(this.getVersionSummary());
  }

  stableKnownSummary(): VersionSummary {
    const localSummary = this.getVersionSummary();
    const writers = new Set(Object.keys(localSummary));

    for (const summary of this.peerKnowledge.values()) {
      for (const writerId of Object.keys(summary)) {
        writers.add(writerId);
      }
    }

    const stable: Record<PeerId, number> = {};

    for (const writerId of [...writers].sort()) {
      const counters = [localSummary[writerId] ?? 0];

      for (const summary of this.peerKnowledge.values()) {
        counters.push(summary[writerId] ?? 0);
      }

      const minimum = Math.min(...counters);

      if (minimum > 0) {
        stable[writerId] = minimum;
      }
    }

    return Object.freeze(stable);
  }
}

function highestContiguousCounter(counters: ReadonlySet<number>): number {
  let counter = 0;

  while (counters.has(counter + 1)) {
    counter += 1;
  }

  return counter;
}

export function normalizeSummary(summary: VersionSummary): VersionSummary {
  const normalized: Record<PeerId, number> = {};

  for (const [peerId, counter] of Object.entries(summary).sort(([left], [right]) => left.localeCompare(right))) {
    if (counter > 0) {
      normalized[peerId] = counter;
    }
  }

  return Object.freeze(normalized);
}

export function hasSeen(summary: VersionSummary, operation: Operation): boolean {
  return (summary[operation.peer_id] ?? 0) >= operation.ts.counter;
}
