import type { LamportTimestamp, PeerId } from "../core/types.ts";

export class LamportClock {
  readonly peerId: PeerId;
  private counter: number;

  constructor(peerId: PeerId, initialCounter = 0) {
    this.peerId = peerId;
    this.counter = initialCounter;
  }

  peek(): LamportTimestamp {
    return Object.freeze({ counter: this.counter, peerId: this.peerId });
  }

  tick(): LamportTimestamp {
    this.counter += 1;
    return this.peek();
  }

  observe(remote: LamportTimestamp): LamportTimestamp {
    this.counter = Math.max(this.counter, remote.counter) + 1;
    return this.peek();
  }
}

