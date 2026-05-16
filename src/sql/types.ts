import type {
  ColumnName,
  DatabaseSchema,
  RowId,
  ScalarValue,
  TableName,
  TransactionId,
} from "../core/types.ts";
import type { VisibleRow } from "../crdt/types.ts";

export interface CreateTableCommand {
  readonly kind: "create_table";
  readonly schema: DatabaseSchema;
}

export interface InsertCommand {
  readonly kind: "insert";
  readonly table: TableName;
  readonly rowId: RowId;
  readonly values: Readonly<Record<ColumnName, ScalarValue>>;
  readonly transactionId?: TransactionId;
}

export interface UpdateCommand {
  readonly kind: "update";
  readonly table: TableName;
  readonly rowId: RowId;
  readonly values: Readonly<Record<ColumnName, ScalarValue>>;
  readonly transactionId?: TransactionId;
}

export interface DeleteCommand {
  readonly kind: "delete";
  readonly table: TableName;
  readonly rowId: RowId;
  readonly transactionId?: TransactionId;
}

export type RelationalCommand =
  | CreateTableCommand
  | InsertCommand
  | UpdateCommand
  | DeleteCommand;

export interface PointLookup {
  readonly table: TableName;
  readonly rowId: RowId;
}

export interface RangeScan {
  readonly table: TableName;
  readonly index?: string;
  readonly lower?: readonly ScalarValue[];
  readonly upper?: readonly ScalarValue[];
  readonly limit?: number;
}

export interface QueryEngine {
  get(query: PointLookup): Promise<VisibleRow | undefined>;
  scan(query: RangeScan): AsyncIterable<VisibleRow>;
}
