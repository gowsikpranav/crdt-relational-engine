import type {
  ColumnName,
  ConstraintName,
  HashHex,
  RowId,
  ScalarValue,
  TableName,
} from "../core/types.ts";

export interface IndexKey {
  readonly table: TableName;
  readonly columns: readonly ColumnName[];
  readonly values: readonly ScalarValue[];
  readonly encoded: Uint8Array;
}

export interface IndexEntry {
  readonly key: IndexKey;
  readonly rowId: RowId;
  readonly rowHash: HashHex;
}

export interface SecondaryIndex {
  readonly name: string;
  readonly table: TableName;
  readonly columns: readonly ColumnName[];
  readonly uniqueConstraint?: ConstraintName;
}

export interface IndexSnapshot {
  readonly indexName: string;
  readonly entries: readonly IndexEntry[];
  readonly hash: HashHex;
}
