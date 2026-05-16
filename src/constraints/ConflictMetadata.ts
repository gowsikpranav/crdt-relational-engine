import type { LamportTimestamp, RowId, ScalarValue } from "../core/types.ts";
import type { RowCRDT } from "../crdt/RowCRDT.ts";
import type { UniqueConstraint } from "../indexes/UniqueIndex.ts";

export type ConflictReason = "duplicate_email";

export interface ConflictCandidate {
  readonly row: RowCRDT;
  readonly rowId: RowId;
  readonly key: string;
  readonly keyHash: string;
  readonly values: readonly ScalarValue[];
  readonly timestamp: LamportTimestamp;
}

export interface DuplicateConflict {
  readonly constraint: UniqueConstraint;
  readonly key: string;
  readonly keyHash: string;
  readonly values: readonly ScalarValue[];
  readonly candidates: readonly ConflictCandidate[];
}

export interface ConflictMetadata {
  readonly rowId: RowId;
  readonly conflicted: true;
  readonly conflict_reason: ConflictReason;
  readonly loses_to: RowId;
  readonly constraint: string;
  readonly key: string;
  readonly keyHash: string;
}

export interface ArbitrationDecision {
  readonly conflict: DuplicateConflict;
  readonly winner: ConflictCandidate;
  readonly losers: readonly ConflictCandidate[];
  readonly metadata: readonly ConflictMetadata[];
  readonly decisionHash: string;
}

