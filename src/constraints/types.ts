import type {
  ConstraintName,
  ForeignKeyAction,
  HashHex,
  RowId,
  ScalarValue,
  TableName,
} from "../core/types.ts";

export interface UniqueKeyGroup {
  readonly table: TableName;
  readonly constraint: ConstraintName;
  readonly values: readonly ScalarValue[];
  readonly candidateRows: readonly RowId[];
}

export interface UniqueDecision {
  readonly group: UniqueKeyGroup;
  readonly winner: RowId;
  readonly losers: readonly RowId[];
  readonly decisionHash: HashHex;
}

export type ForeignKeyVisibility = "visible" | "fk_blocked" | "derived_null" | "derived_hidden";

export interface ForeignKeyDecision {
  readonly table: TableName;
  readonly rowId: RowId;
  readonly constraint: ConstraintName;
  readonly parentTable: TableName;
  readonly parentRowId?: RowId;
  readonly action: ForeignKeyAction;
  readonly visibility: ForeignKeyVisibility;
  readonly decisionHash: HashHex;
}

export interface ConstraintSnapshot {
  readonly unique: readonly UniqueDecision[];
  readonly foreignKeys: readonly ForeignKeyDecision[];
  readonly hash: HashHex;
}
