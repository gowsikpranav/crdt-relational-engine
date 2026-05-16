import { stableHash } from "../core/canonical.ts";
import type {
  ArbitrationDecision,
  ConflictCandidate,
  ConflictMetadata,
  DuplicateConflict,
} from "./ConflictMetadata.ts";

export class ArbitrationEngine {
  static arbitrate(conflict: DuplicateConflict): ArbitrationDecision {
    const ranked = [...conflict.candidates].sort(compareConflictCandidates);
    const winner = ranked[0];
    const losers = ranked.slice(1);
    const metadata = losers.map((candidate): ConflictMetadata => Object.freeze({
      rowId: candidate.rowId,
      conflicted: true,
      conflict_reason: "duplicate_email",
      loses_to: winner.rowId,
      constraint: conflict.constraint.name,
      key: conflict.key,
      keyHash: conflict.keyHash,
    }));

    return Object.freeze({
      conflict,
      winner,
      losers: Object.freeze(losers),
      metadata: Object.freeze(metadata),
      decisionHash: stableHash({
        constraint: conflict.constraint.name,
        key: conflict.key,
        winner: winner.rowId,
        losers: losers.map((candidate) => candidate.rowId).sort(),
      }),
    });
  }
}

export function compareConflictCandidates(left: ConflictCandidate, right: ConflictCandidate): number {
  if (left.timestamp.counter !== right.timestamp.counter) {
    return left.timestamp.counter - right.timestamp.counter;
  }

  const byPeer = left.timestamp.peerId.localeCompare(right.timestamp.peerId);

  if (byPeer !== 0) {
    return byPeer;
  }

  return left.rowId.localeCompare(right.rowId);
}

