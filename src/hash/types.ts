import type { HashHex, ScalarValue } from "../core/types.ts";

export type CanonicalValue =
  | ScalarValue
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue };

export interface CanonicalEncoder {
  encode(value: CanonicalValue): Uint8Array;
  hash(value: CanonicalValue): HashHex;
}

export interface SnapshotHasher<TSnapshot> {
  hashSnapshot(snapshot: TSnapshot): HashHex;
  hashRows(rows: readonly CanonicalValue[]): HashHex;
  hashRange(values: readonly CanonicalValue[]): HashHex;
}
