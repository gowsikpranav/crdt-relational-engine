import type { HashHex, LamportTimestamp, PeerId } from "../core/types.ts";
import type { SyncMessage } from "../sync/types.ts";

export interface LamportClockAdapter {
  readonly peerId: PeerId;
  now(): LamportTimestamp;
  observe(timestamp: LamportTimestamp): LamportTimestamp;
}

export interface PairwiseTransport {
  connect(peerId: PeerId): AsyncIterable<SyncMessage>;
  send(peerId: PeerId, message: SyncMessage): Promise<void>;
}

export interface DurableBytesStore {
  read(key: string): Promise<Uint8Array | undefined>;
  write(key: string, bytes: Uint8Array, expectedHash?: HashHex): Promise<HashHex>;
  delete(key: string): Promise<void>;
  list(prefix: string): AsyncIterable<string>;
}

export interface HostAdapters {
  readonly clock: LamportClockAdapter;
  readonly transport: PairwiseTransport;
  readonly bytes: DurableBytesStore;
}
