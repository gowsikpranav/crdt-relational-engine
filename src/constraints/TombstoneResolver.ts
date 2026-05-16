import { canonicalize, stableHash } from "../core/canonical.ts";
import type { ForeignKeySchema, RowId, ScalarValue } from "../core/types.ts";
import type { RowCRDT } from "../crdt/RowCRDT.ts";
import type { TableCRDT } from "../crdt/TableCRDT.ts";
import type { FKMetadata, ParentReferenceState } from "./FKMetadata.ts";

export interface ParentResolution {
  readonly state: ParentReferenceState;
  readonly row?: RowCRDT;
  readonly key: string;
  readonly keyHash: string;
}

export class TombstoneResolver {
  static resolveParent(
    parentTable: TableCRDT | undefined,
    constraint: ForeignKeySchema,
    childValues: readonly ScalarValue[],
  ): ParentResolution {
    const key = canonicalize(childValues);
    const row = TombstoneResolver.findParent(parentTable, constraint.parentColumns, childValues);

    if (!row) {
      return Object.freeze({
        state: "missing",
        key,
        keyHash: stableHash(key),
      });
    }

    return Object.freeze({
      state: row.isDeleted() ? "tombstoned" : "live",
      row,
      key,
      keyHash: stableHash(key),
    });
  }

  static metadataFor(
    constraint: ForeignKeySchema,
    childRow: RowCRDT,
    childValues: readonly ScalarValue[],
    parent: ParentResolution,
  ): FKMetadata {
    const base = {
      policy: "TOMBSTONE" as const,
      constraint: constraint.name,
      childTable: constraint.table,
      childRowId: childRow.pk,
      childColumns: constraint.columns,
      parentTable: constraint.parentTable,
      parentColumns: constraint.parentColumns,
      parentRowId: parent.row?.pk,
      parentState: parent.state,
      key: parent.key,
      keyHash: parent.keyHash,
      referenceIntact: parent.state !== "missing",
      parentDeleted: parent.state === "tombstoned" ? true as const : undefined,
      parentDeletedTs: parent.row?.tombstone?.deleted_ts,
    };

    return Object.freeze({
      ...base,
      metadataHash: stableHash(base),
    });
  }

  static readKey(row: RowCRDT, columns: readonly string[]): readonly ScalarValue[] | undefined {
    const values: ScalarValue[] = [];

    for (const column of columns) {
      if (column === "id") {
        values.push(row.pk);
        continue;
      }

      const cell = row.cells.get(column);

      if (!cell || cell.value === null) {
        return undefined;
      }

      values.push(cell.value);
    }

    return Object.freeze(values);
  }

  private static findParent(
    parentTable: TableCRDT | undefined,
    columns: readonly string[],
    childValues: readonly ScalarValue[],
  ): RowCRDT | undefined {
    if (!parentTable) {
      return undefined;
    }

    const childKey = canonicalize(childValues);

    for (const row of [...parentTable.rows.values()].sort((left, right) => left.pk.localeCompare(right.pk))) {
      const parentValues = TombstoneResolver.readKey(row, columns);

      if (parentValues && canonicalize(parentValues) === childKey) {
        return row;
      }
    }

    return undefined;
  }
}
