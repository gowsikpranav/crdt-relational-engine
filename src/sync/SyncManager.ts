import type { Operation, PeerId } from "../core/types.ts";
import { compareOperationOrder } from "../core/ordering.ts";
import { OperationLog } from "../storage/OperationLog.ts";
import { hasSeen, PeerState, type VersionSummary } from "./PeerState.ts";
import {
  createOpsBatchHash,
  createPeerVersionSummary,
  type SyncAckMessage,
  type SyncMessage,
  type SyncOpsMessage,
  type SyncSummaryMessage,
} from "./SyncMessage.ts";

export interface SyncResult {
  readonly messages: readonly SyncMessage[];
  readonly sent: Readonly<Record<PeerId, number>>;
  readonly received: Readonly<Record<PeerId, number>>;
  readonly changed: boolean;
}

export class SyncManager {
  readonly peerId: PeerId;
  readonly state: PeerState;
  private log: OperationLog;

  constructor(peerId: PeerId, log: OperationLog = new OperationLog()) {
    this.peerId = peerId;
    this.log = log;
    this.state = new PeerState(peerId);
    this.state.observeOperations(log.toArray());
  }

  appendLocalOperation(operation: Operation): void {
    this.log = this.log.append(operation);
    this.state.observeOperation(operation);
  }

  getOperationLog(): OperationLog {
    return this.log;
  }

  getVersionSummary(): VersionSummary {
    return this.state.getVersionSummary();
  }

  get_peer_version_summaries(): Readonly<Record<PeerId, VersionSummary>> {
    return this.state.getPeerVersionSummaries();
  }

  createSummaryMessage(): SyncSummaryMessage {
    return Object.freeze({
      type: "summary",
      from: this.peerId,
      version: createPeerVersionSummary(this.peerId, this.getVersionSummary()),
    });
  }

  receiveSummary(message: SyncSummaryMessage): void {
    this.state.rememberPeerSummary(message.from, message.version.summary);
  }

  get_unseen_ops(peer: SyncManager | PeerState | VersionSummary): readonly Operation[] {
    const peerSummary = peer instanceof SyncManager
      ? peer.getVersionSummary()
      : peer instanceof PeerState
        ? peer.getVersionSummary()
        : peer;

    return Object.freeze(
      this.log
        .toArray()
        .filter((operation) => !hasSeen(peerSummary, operation))
        .sort(compareOperationOrder),
    );
  }

  createOpsMessage(peer: SyncManager): SyncOpsMessage {
    const operations = this.get_unseen_ops(peer);

    return Object.freeze({
      type: "ops",
      from: this.peerId,
      to: peer.peerId,
      operations,
      senderVersion: createPeerVersionSummary(this.peerId, this.getVersionSummary()),
      batchHash: createOpsBatchHash(operations),
    });
  }

  apply_remote_ops(messageOrOperations: SyncOpsMessage | readonly Operation[]): number {
    let message: SyncOpsMessage | undefined;
    let operations: readonly Operation[];

    if (isSyncOpsMessage(messageOrOperations)) {
      message = messageOrOperations;
      operations = message.operations;
    } else {
      operations = messageOrOperations;
    }

    const before = this.log.size;

    for (const operation of [...operations].sort(compareOperationOrder)) {
      this.log = this.log.append(operation);
      this.state.observeOperation(operation);
    }

    if (message) {
      this.state.rememberPeerSummary(
        message.from,
        message.senderVersion.summary,
      );
    }

    return this.log.size - before;
  }

  createAckMessage(to: PeerId, receivedOps: number): SyncAckMessage {
    return Object.freeze({
      type: "ack",
      from: this.peerId,
      to,
      receivedOps,
      version: createPeerVersionSummary(this.peerId, this.getVersionSummary()),
    });
  }

  receiveAck(message: SyncAckMessage): void {
    this.state.rememberPeerSummary(message.from, message.version.summary);
  }

  sync_with(peer: SyncManager): SyncResult {
    const messages: SyncMessage[] = [];

    const localSummary = this.createSummaryMessage();
    const remoteSummary = peer.createSummaryMessage();
    messages.push(localSummary, remoteSummary);

    this.receiveSummary(remoteSummary);
    peer.receiveSummary(localSummary);

    // Compute both directions before either side applies remote operations.
    // That keeps the pairwise exchange symmetric and order-independent.
    const localOps = this.createOpsMessage(peer);
    const remoteOps = peer.createOpsMessage(this);
    messages.push(localOps, remoteOps);

    const peerReceived = peer.apply_remote_ops(localOps);
    const localReceived = this.apply_remote_ops(remoteOps);

    const localAck = this.createAckMessage(peer.peerId, localReceived);
    const remoteAck = peer.createAckMessage(this.peerId, peerReceived);
    this.receiveAck(remoteAck);
    peer.receiveAck(localAck);
    messages.push(localAck, remoteAck);

    return Object.freeze({
      messages,
      sent: Object.freeze({
        [this.peerId]: localOps.operations.length,
        [peer.peerId]: remoteOps.operations.length,
      }),
      received: Object.freeze({
        [this.peerId]: localReceived,
        [peer.peerId]: peerReceived,
      }),
      changed: localReceived > 0 || peerReceived > 0,
    });
  }

  compactKnownOperations(): void {
    const stable = this.state.stableKnownSummary();

    this.log = new OperationLog(
      this.log.toArray().filter((operation) => {
        const stableCounter = stable[operation.peer_id] ?? 0;
        return operation.ts.counter > stableCounter;
      }),
    );
  }
}

function isSyncOpsMessage(value: SyncOpsMessage | readonly Operation[]): value is SyncOpsMessage {
  return !Array.isArray(value) && "operations" in value;
}
