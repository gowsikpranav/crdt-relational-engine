import type {
  DatabaseSchema,
  HashHex,
  AnyOperationEnvelope,
  OperationId,
  PeerId,
} from "../core/types.ts";
import type { CrdtRow } from "../crdt/types.ts";
import type { PeerCursor } from "../sync/types.ts";

export interface OperationLogSegment {
  readonly from?: OperationId;
  readonly to?: OperationId;
  readonly operations: readonly AnyOperationEnvelope[];
  readonly segmentHash: HashHex;
}

export interface CanonicalSnapshot {
  readonly schema: DatabaseSchema;
  readonly rows: readonly CrdtRow[];
  readonly cursors: readonly PeerCursor[];
  readonly lowWatermark: readonly PeerCursor[];
  readonly hash: HashHex;
}

export interface StorageEngine {
  append(operation: AnyOperationEnvelope): Promise<void>;
  readSince(cursor: PeerCursor): AsyncIterable<OperationLogSegment>;
  readSnapshot(hash?: HashHex): Promise<CanonicalSnapshot | undefined>;
  writeSnapshot(snapshot: CanonicalSnapshot): Promise<void>;
  updateCursor(peerId: PeerId, cursor: PeerCursor): Promise<void>;
}
