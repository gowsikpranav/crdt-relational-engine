import { LamportClock } from "../crdt/LamportClock.ts";
import { MergeEngine } from "../crdt/MergeEngine.ts";
import { OperationLog } from "../storage/OperationLog.ts";
import type { ColumnName, Operation, OperationField, PeerId, ScalarValue, TableName } from "../core/types.ts";
import { SchemaManager } from "./SchemaManager.ts";
import { SelectEngine, type SQLRow } from "./SelectEngine.ts";
import type { ParsedSQL } from "./SQLParser.ts";

export type SQLExecutionResult =
  | { readonly kind: "ok"; readonly rowsAffected: number }
  | { readonly kind: "rows"; readonly rows: readonly SQLRow[] };

export class QueryExecutor {
  private readonly peerId: PeerId;
  private readonly clock: LamportClock;
  private readonly schema: SchemaManager;
  private log: OperationLog;
  private sequence = 0;

  constructor(
    peerId: PeerId,
    clock: LamportClock,
    schema: SchemaManager,
    log: OperationLog,
  ) {
    this.peerId = peerId;
    this.clock = clock;
    this.schema = schema;
    this.log = log;
  }

  execute(command: ParsedSQL): SQLExecutionResult {
    switch (command.kind) {
      case "create_table":
        this.schema.createTable(command);
        return Object.freeze({ kind: "ok", rowsAffected: 0 });
      case "create_index":
        this.schema.createIndex(command);
        return Object.freeze({ kind: "ok", rowsAffected: 0 });
      case "insert":
        return this.insert(command.table, Object.fromEntries((command.columns ?? this.schema.columnsForInsert(command.table)).map((column, index) => [
          column,
          command.values[index],
        ])));
      case "update":
        return this.update(command.table, command.where.column, command.where.value, command.values);
      case "delete":
        return this.delete(command.table, command.where.column, command.where.value);
      case "select":
        return Object.freeze({
          kind: "rows",
          rows: SelectEngine.select(
            MergeEngine.fromLog(command.table, this.log),
            command,
            this.schema.uniqueConstraintsFor(command.table),
          ),
        });
    }
  }

  getOperationLog(): OperationLog {
    return this.log;
  }

  replaceLog(log: OperationLog): void {
    this.log = log;
    for (const operation of log.toArray()) {
      this.clock.observe(operation.ts);
    }
  }

  private insert(table: TableName, values: Readonly<Record<ColumnName, ScalarValue>>): SQLExecutionResult {
    const rowId = this.schema.rowIdFor(table, values);
    let rowsAffected = 0;

    for (const [field, value] of Object.entries(values).sort(([left], [right]) => left.localeCompare(right))) {
      this.appendOperation(table, rowId, field, value, "set");
      rowsAffected += 1;
    }

    return Object.freeze({ kind: "ok", rowsAffected });
  }

  private update(
    table: TableName,
    whereColumn: ColumnName,
    whereValue: ScalarValue,
    values: Readonly<Record<ColumnName, ScalarValue>>,
  ): SQLExecutionResult {
    let rowsAffected = 0;

    for (const rowId of this.rowIdsMatching(table, whereColumn, whereValue)) {
      for (const [field, value] of Object.entries(values).sort(([left], [right]) => left.localeCompare(right))) {
        this.appendOperation(table, rowId, field, value, "set");
        rowsAffected += 1;
      }
    }

    return Object.freeze({ kind: "ok", rowsAffected });
  }

  private delete(table: TableName, whereColumn: ColumnName, whereValue: ScalarValue): SQLExecutionResult {
    let rowsAffected = 0;

    for (const rowId of this.rowIdsMatching(table, whereColumn, whereValue)) {
      this.appendOperation(table, rowId, "__tombstone__", null, "delete");
      rowsAffected += 1;
    }

    return Object.freeze({ kind: "ok", rowsAffected });
  }

  private appendOperation(
    table: TableName,
    pk: string,
    field: OperationField,
    value: ScalarValue,
    type: "set" | "delete",
  ): void {
    const ts = this.clock.tick();
    this.sequence += 1;
    const operation: Operation = Object.freeze({
      op_id: `${this.peerId}:${ts.counter}:${this.sequence}`,
      type,
      table,
      pk,
      field,
      value,
      ts,
      peer_id: this.peerId,
    });

    this.log = this.log.append(operation);
  }

  private rowIdsMatching(table: TableName, column: ColumnName, value: ScalarValue): readonly string[] {
    if (column === this.schema.primaryKeyFor(table)) {
      return Object.freeze([String(value)]);
    }

    return Object.freeze(
      MergeEngine.fromLog(table, this.log)
        .visibleRows()
        .map((row): { readonly rowId: string; readonly values: Readonly<Record<string, ScalarValue>> } => ({
          rowId: row.pk,
          values: {
            id: row.pk,
            ...row.values(),
          },
        }))
        .filter((row) => row.values[column] === value)
        .map((row) => row.rowId),
    );
  }
}
