import type { HashHex, LamportTimestamp, RowId, ScalarValue, TableName } from "../core/types.ts";

export type FKPolicy = "TOMBSTONE";
export type ParentReferenceState = "live" | "tombstoned" | "missing";

export interface FKMetadata {
  readonly policy: FKPolicy;
  readonly constraint: string;
  readonly childTable: TableName;
  readonly childRowId: RowId;
  readonly childColumns: readonly string[];
  readonly parentTable: TableName;
  readonly parentColumns: readonly string[];
  readonly parentRowId?: RowId | undefined;
  readonly parentState: ParentReferenceState;
  readonly key: string;
  readonly keyHash: HashHex;
  readonly referenceIntact: boolean;
  readonly parentDeleted?: true | undefined;
  readonly parentDeletedTs?: LamportTimestamp | undefined;
  readonly metadataHash: HashHex;
}

export interface ReferentialRow {
  readonly table: TableName;
  readonly rowId: RowId;
  readonly values: Readonly<Record<string, ScalarValue>>;
  readonly tombstone?: {
    readonly deleted: true;
    readonly deleted_ts: LamportTimestamp;
  } | undefined;
  readonly rowHash: HashHex;
}
