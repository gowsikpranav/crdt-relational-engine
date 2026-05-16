import type { HashHex, Operation, PeerId } from "../core/types.ts";
import { stableHash } from "../core/canonical.ts";
import type { VersionSummary } from "./PeerState.ts";

export interface PeerVersionSummary {
  readonly peerId: PeerId;
  readonly summary: VersionSummary;
  readonly summaryHash: HashHex;
}

export interface SyncSummaryMessage {
  readonly type: "summary";
  readonly from: PeerId;
  readonly version: PeerVersionSummary;
}

export interface SyncOpsMessage {
  readonly type: "ops";
  readonly from: PeerId;
  readonly to: PeerId;
  readonly operations: readonly Operation[];
  readonly senderVersion: PeerVersionSummary;
  readonly batchHash: HashHex;
}

export interface SyncAckMessage {
  readonly type: "ack";
  readonly from: PeerId;
  readonly to: PeerId;
  readonly receivedOps: number;
  readonly version: PeerVersionSummary;
}

export type SyncMessage = SyncSummaryMessage | SyncOpsMessage | SyncAckMessage;

export function createPeerVersionSummary(peerId: PeerId, summary: VersionSummary): PeerVersionSummary {
  return Object.freeze({
    peerId,
    summary,
    summaryHash: stableHash(summary),
  });
}

export function createOpsBatchHash(operations: readonly Operation[]): HashHex {
  return stableHash(operations.map((operation) => operation.op_id));
}

