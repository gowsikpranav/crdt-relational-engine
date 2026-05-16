import { stableHash } from "../core/canonical.ts";
import type { ForeignKeyAction, ForeignKeySchema, RowId, ScalarValue, TableName } from "../core/types.ts";
import type { RowCRDT } from "../crdt/RowCRDT.ts";
import type { TableCRDT } from "../crdt/TableCRDT.ts";
import type { ForeignKeyVisibility } from "./types.ts";

export interface ForeignKeyMetadata {
  readonly rowId: RowId;
  readonly constraint: string;
  readonly parentTable: TableName;
  readonly parentRowId?: RowId | undefined;
  readonly action: ForeignKeyAction;
  readonly visibility: ForeignKeyVisibility;
  readonly key: string;
  readonly keyHash: string;
}

export interface ForeignKeyConstraintResult {
  readonly decisions: ReadonlyMap<RowId, readonly ForeignKeyMetadata[]>;
  readonly activeRows: ReadonlyMap<RowId, RowCRDT>;
  readonly blockedRows: ReadonlyMap<RowId, RowCRDT>;
  readonly hiddenRows: ReadonlyMap<RowId, RowCRDT>;
  readonly derivedValues: ReadonlyMap<RowId, Readonly<Record<string, ScalarValue>>>;
  readonly resultHash: string;
}

interface ParentCandidate {
  readonly row: RowCRDT;
  readonly key: string;
}

export class ForeignKeyConstraintEngine {
  static evaluate(
    childTable: TableCRDT,
    tables: ReadonlyMap<TableName, TableCRDT>,
    constraints: readonly ForeignKeySchema[],
  ): ForeignKeyConstraintResult {
    const applicable = constraints
      .filter((constraint) => constraint.table === childTable.name)
      .sort((left, right) => left.name.localeCompare(right.name));
    const decisions = new Map<RowId, ForeignKeyMetadata[]>();
    const activeRows = new Map<RowId, RowCRDT>();
    const blockedRows = new Map<RowId, RowCRDT>();
    const hiddenRows = new Map<RowId, RowCRDT>();
    const derivedValues = new Map<RowId, Readonly<Record<string, ScalarValue>>>();

    for (const row of childTable.visibleRows()) {
      let rowVisibility: ForeignKeyVisibility = "visible";
      const rowDerivedValues: Record<string, ScalarValue> = {};

      for (const constraint of applicable) {
        const metadata = evaluateRow(row, tables, constraint);

        if (!metadata) {
          continue;
        }

        const rowDecisions = decisions.get(row.pk) ?? [];
        rowDecisions.push(metadata);
        decisions.set(row.pk, rowDecisions);

        if (metadata.visibility === "derived_hidden") {
          rowVisibility = "derived_hidden";
        } else if (metadata.visibility === "fk_blocked" && rowVisibility !== "derived_hidden") {
          rowVisibility = "fk_blocked";
        } else if (metadata.visibility === "derived_null" && rowVisibility === "visible") {
          rowVisibility = "derived_null";
        }

        if (metadata.visibility === "derived_null") {
          for (const column of constraint.columns) {
            rowDerivedValues[column] = null;
          }
        }
      }

      if (Object.keys(rowDerivedValues).length > 0) {
        derivedValues.set(row.pk, Object.freeze(rowDerivedValues));
      }

      if (rowVisibility === "derived_hidden") {
        hiddenRows.set(row.pk, row);
      } else if (rowVisibility === "fk_blocked") {
        blockedRows.set(row.pk, row);
      } else {
        activeRows.set(row.pk, row);
      }
    }

    const frozenDecisions = new Map(
      [...decisions.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([rowId, metadata]) => [
          rowId,
          Object.freeze([...metadata].sort((left, right) => left.constraint.localeCompare(right.constraint))),
        ]),
    );

    return Object.freeze({
      decisions: frozenDecisions,
      activeRows,
      blockedRows,
      hiddenRows,
      derivedValues,
      resultHash: stableHash({
        activeRows: [...activeRows.keys()].sort(),
        blockedRows: [...blockedRows.keys()].sort(),
        decisions: [...frozenDecisions.entries()],
        derivedValues: [...derivedValues.entries()].sort(([left], [right]) => left.localeCompare(right)),
        hiddenRows: [...hiddenRows.keys()].sort(),
      }),
    });
  }
}

function evaluateRow(
  row: RowCRDT,
  tables: ReadonlyMap<TableName, TableCRDT>,
  constraint: ForeignKeySchema,
): ForeignKeyMetadata | undefined {
  const childValues = readKey(row, constraint.columns);

  if (!childValues) {
    return undefined;
  }

  const key = JSON.stringify(childValues);
  const parent = findParent(tables.get(constraint.parentTable), constraint.parentColumns, childValues);

  if (parent && !parent.row.isDeleted()) {
    return Object.freeze({
      rowId: row.pk,
      constraint: constraint.name,
      parentTable: constraint.parentTable,
      parentRowId: parent.row.pk,
      action: constraint.onDelete,
      visibility: "visible",
      key,
      keyHash: stableHash(key),
    });
  }

  return Object.freeze({
    rowId: row.pk,
    constraint: constraint.name,
    parentTable: constraint.parentTable,
    parentRowId: parent?.row.pk,
    action: constraint.onDelete,
    visibility: visibilityForMissingParent(constraint.onDelete),
    key,
    keyHash: stableHash(key),
  });
}

function visibilityForMissingParent(action: ForeignKeyAction): ForeignKeyVisibility {
  if (action === "set_null") {
    return "derived_null";
  }

  if (action === "cascade") {
    return "derived_hidden";
  }

  return "fk_blocked";
}

function findParent(
  parentTable: TableCRDT | undefined,
  columns: readonly string[],
  childValues: readonly ScalarValue[],
): ParentCandidate | undefined {
  if (!parentTable) {
    return undefined;
  }

  const childKey = JSON.stringify(childValues);

  for (const row of [...parentTable.rows.values()].sort((left, right) => left.pk.localeCompare(right.pk))) {
    const parentValues = readKey(row, columns);

    if (parentValues && JSON.stringify(parentValues) === childKey) {
      return Object.freeze({
        row,
        key: childKey,
      });
    }
  }

  return undefined;
}

function readKey(row: RowCRDT, columns: readonly string[]): readonly ScalarValue[] | undefined {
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
