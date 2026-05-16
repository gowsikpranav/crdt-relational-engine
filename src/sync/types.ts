import type {
  DatabaseId,
  HashHex,
  AnyOperationEnvelope,
  OperationId,
  PeerId,
} from "../core/types.ts";

export interface PeerCursor {
  readonly peerId: PeerId;
  readonly highestContiguousCounter: number;
  readonly acceptedSnapshotHash?: HashHex;
}

export interface OperationRange {
  readonly peerId: PeerId;
  readonly fromCounter: number;
  readonly toCounter: number;
  readonly rangeHash: HashHex;
}

export interface SyncHello {
  readonly type: "hello";
  readonly databaseId: DatabaseId;
  readonly peerId: PeerId;
  readonly schemaHash: HashHex;
  readonly snapshotHash: HashHex;
  readonly logHead: readonly OperationId[];
  readonly cursors: readonly PeerCursor[];
}

export interface SyncSummary {
  readonly type: "summary";
  readonly peerId: PeerId;
  readonly lowWatermark: readonly PeerCursor[];
  readonly ranges: readonly OperationRange[];
  readonly snapshotAvailable: boolean;
}

export interface SyncWant {
  readonly type: "want";
  readonly peerId: PeerId;
  readonly ranges: readonly OperationRange[];
  readonly snapshotHash?: HashHex;
}

export interface SyncOpsBatch {
  readonly type: "ops";
  readonly peerId: PeerId;
  readonly operations: readonly AnyOperationEnvelope[];
  readonly batchHash: HashHex;
}

export interface SyncSnapshotChunk {
  readonly type: "snapshot";
  readonly peerId: PeerId;
  readonly snapshotHash: HashHex;
  readonly chunkIndex: number;
  readonly chunkCount: number;
  readonly chunkHash: HashHex;
  readonly bytes: Uint8Array;
}

export interface SyncAck {
  readonly type: "ack";
  readonly peerId: PeerId;
  readonly cursors: readonly PeerCursor[];
  readonly appliedHash: HashHex;
}

export interface SyncDone {
  readonly type: "done";
  readonly peerId: PeerId;
  readonly snapshotHash: HashHex;
}

export type SyncMessage =
  | SyncHello
  | SyncSummary
  | SyncWant
  | SyncOpsBatch
  | SyncSnapshotChunk
  | SyncAck
  | SyncDone;
