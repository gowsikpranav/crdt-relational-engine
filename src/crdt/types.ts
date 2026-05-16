import type {
  ColumnName,
  HashHex,
  LamportTimestamp,
  OperationEnvelope,
  OperationId,
  RowId,
  ScalarValue,
  TableName,
} from "../core/types.ts";

export interface CellRegister {
  readonly value: ScalarValue;
  readonly timestamp: LamportTimestamp;
  readonly opId: OperationId;
}

export interface RowTombstone {
  readonly deleted: true;
  readonly timestamp: LamportTimestamp;
  readonly opId: OperationId;
}

export interface CrdtRow {
  readonly table: TableName;
  readonly rowId: RowId;
  readonly cells: Readonly<Record<ColumnName, CellRegister>>;
  readonly tombstone?: RowTombstone;
  readonly stateHash: HashHex;
}

export interface SetCellPayload {
  readonly table: TableName;
  readonly rowId: RowId;
  readonly column: ColumnName;
  readonly value: ScalarValue;
}

export interface DeleteRowPayload {
  readonly table: TableName;
  readonly rowId: RowId;
}

export type SetCellOperation = OperationEnvelope<"set_cell", SetCellPayload>;
export type DeleteRowOperation = OperationEnvelope<"delete_row", DeleteRowPayload>;

export type RowOperation = SetCellOperation | DeleteRowOperation;

export interface RowMergeInput {
  readonly current?: CrdtRow;
  readonly incoming: RowOperation;
}

export interface RowMergeResult {
  readonly row: CrdtRow;
  readonly changed: boolean;
}

export interface VisibleRow {
  readonly table: TableName;
  readonly rowId: RowId;
  readonly values: Readonly<Record<ColumnName, ScalarValue>>;
  readonly sourceHash: HashHex;
}
