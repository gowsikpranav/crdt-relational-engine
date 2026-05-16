import type { ColumnName, LamportTimestamp, Operation, RowId, TableName } from "../core/types.ts";
import { compareLamport, compareOperationOrder } from "../core/ordering.ts";
import { OperationLog } from "../storage/OperationLog.ts";
import { LWWRegister } from "./LWWRegister.ts";
import { RowCRDT, type RowTombstone } from "./RowCRDT.ts";
import { TableCRDT } from "./TableCRDT.ts";

export class MergeEngine {
  // Positive means left wins. Timestamp order is deterministic on every replica:
  // higher counter wins; when counters match, lexicographically smaller peer id wins.
  static compareTimestamps(left: LamportTimestamp, right: LamportTimestamp): number {
    return compareLamport(left, right);
  }

  static mergeFields(
    left: ReadonlyMap<ColumnName, LWWRegister>,
    right: ReadonlyMap<ColumnName, LWWRegister>,
  ): ReadonlyMap<ColumnName, LWWRegister> {
    const fields = new Map<ColumnName, LWWRegister>();
    const fieldNames = new Set([...left.keys(), ...right.keys()]);

    for (const fieldName of [...fieldNames].sort()) {
      const leftField = left.get(fieldName);
      const rightField = right.get(fieldName);

      if (leftField && rightField) {
        fields.set(fieldName, leftField.merge(rightField));
      } else if (leftField) {
        fields.set(fieldName, leftField);
      } else if (rightField) {
        fields.set(fieldName, rightField);
      }
    }

    return fields;
  }

  static mergeRows(left: RowCRDT, right: RowCRDT): RowCRDT {
    if (left.table !== right.table || left.pk !== right.pk) {
      throw new Error("cannot merge different rows");
    }

    return new RowCRDT(
      left.table,
      left.pk,
      MergeEngine.mergeFields(left.cells, right.cells),
      MergeEngine.mergeTombstones(left.tombstone, right.tombstone),
    );
  }

  static applyOperations(tableName: TableName, operations: readonly Operation[]): TableCRDT {
    return [...operations]
      .sort(compareOperationOrder)
      .reduce(
        (table, operation) => table.apply(operation),
        TableCRDT.empty(tableName),
      );
  }

  static fromLog(tableName: TableName, log: OperationLog): TableCRDT {
    return MergeEngine.applyOperations(tableName, log.toArray());
  }

  static mergeTables(left: TableCRDT, right: TableCRDT): TableCRDT {
    if (left.name !== right.name) {
      throw new Error("cannot merge different tables");
    }

    const rows = new Map<RowId, RowCRDT>();
    const pks = new Set([...left.rows.keys(), ...right.rows.keys()]);

    for (const pk of [...pks].sort()) {
      const leftRow = left.rows.get(pk);
      const rightRow = right.rows.get(pk);

      if (leftRow && rightRow) {
        rows.set(pk, MergeEngine.mergeRows(leftRow, rightRow));
      } else if (leftRow) {
        rows.set(pk, leftRow);
      } else if (rightRow) {
        rows.set(pk, rightRow);
      }
    }

    return new TableCRDT(left.name, rows);
  }

  static mergeLogs(left: OperationLog, right: OperationLog): OperationLog {
    return left.merge(right);
  }

  private static mergeTombstones(
    left: RowTombstone | undefined,
    right: RowTombstone | undefined,
  ): RowTombstone | undefined {
    if (!left) {
      return right;
    }

    if (!right) {
      return left;
    }

    const timestampOrder = MergeEngine.compareTimestamps(left.ts, right.ts);

    if (timestampOrder > 0) {
      return left;
    }

    if (timestampOrder < 0) {
      return right;
    }

    return left.opId <= right.opId ? left : right;
  }
}
