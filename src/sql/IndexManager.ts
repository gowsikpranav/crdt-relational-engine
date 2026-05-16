import { canonicalize } from "../core/canonical.ts";
import type { RowId, ScalarValue } from "../core/types.ts";
import type { RowCRDT } from "../crdt/RowCRDT.ts";
import type { TableCRDT } from "../crdt/TableCRDT.ts";
import type { IndexMetadata } from "./SchemaManager.ts";

export interface SQLIndexEntry {
  readonly key: string;
  readonly values: readonly ScalarValue[];
  readonly rowIds: readonly RowId[];
}

export interface SQLIndexSnapshot {
  readonly name: string;
  readonly table: string;
  readonly columns: readonly string[];
  readonly entries: readonly SQLIndexEntry[];
}

export class IndexManager {
  static rebuild(index: IndexMetadata, table: TableCRDT): SQLIndexSnapshot {
    const groups = new Map<string, { values: readonly ScalarValue[]; rowIds: RowId[] }>();

    for (const row of table.visibleRows()) {
      const values = readValues(row, index.columns);

      if (!values) {
        continue;
      }

      const key = canonicalize(values);
      const group = groups.get(key) ?? { values, rowIds: [] };
      group.rowIds.push(row.pk);
      groups.set(key, group);
    }

    return Object.freeze({
      name: index.name,
      table: index.table,
      columns: index.columns,
      entries: Object.freeze(
        [...groups.entries()]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, group]) => Object.freeze({
            key,
            values: group.values,
            rowIds: Object.freeze([...group.rowIds].sort()),
          })),
      ),
    });
  }
}

function readValues(row: RowCRDT, columns: readonly string[]): readonly ScalarValue[] | undefined {
  const values: ScalarValue[] = [];
  const rowValues = row.values();

  for (const column of columns) {
    const value = column === "id" ? row.pk : rowValues[column];

    if (value === undefined || value === null) {
      return undefined;
    }

    values.push(value);
  }

  return Object.freeze(values);
}
