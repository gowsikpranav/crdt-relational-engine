import type { ColumnName, ScalarValue } from "../core/types.ts";
import { UniqueConstraintEngine } from "../constraints/UniqueConstraintEngine.ts";
import type { TableCRDT } from "../crdt/TableCRDT.ts";
import type { UniqueConstraint } from "../indexes/UniqueIndex.ts";
import type { ParsedSelect, WhereClause } from "./SQLParser.ts";

export type SQLRow = Readonly<Record<string, ScalarValue>>;

export class SelectEngine {
  static select(
    table: TableCRDT,
    query: ParsedSelect,
    uniqueConstraints: readonly UniqueConstraint[] = [],
  ): readonly SQLRow[] {
    const activeRowIds = uniqueConstraints.length > 0
      ? UniqueConstraintEngine.evaluate(table, uniqueConstraints).winners
      : undefined;

    return Object.freeze(
      table.visibleRows()
        .filter((row) => !activeRowIds || activeRowIds.has(row.pk))
        .map((row) => ({
          id: row.pk,
          ...row.values(),
        }))
        .filter((row) => matchesWhere(row, query.where))
        .map((row) => project(row, query.columns)),
    );
  }
}

function matchesWhere(row: SQLRow, where: WhereClause | undefined): boolean {
  if (!where) {
    return true;
  }

  return row[where.column] === where.value;
}

function project(row: SQLRow, columns: readonly ColumnName[] | "*"): SQLRow {
  if (columns === "*") {
    return Object.freeze({ ...row });
  }

  const projected: Record<string, ScalarValue> = {};

  for (const column of columns) {
    projected[column] = row[column] ?? null;
  }

  return Object.freeze(projected);
}
