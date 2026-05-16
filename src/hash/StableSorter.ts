import type { RowId, TableName } from "../core/types.ts";
import type { RowCRDT } from "../crdt/RowCRDT.ts";
import type { TableCRDT } from "../crdt/TableCRDT.ts";

export class StableSorter {
  static tables(tables: Iterable<TableCRDT>): readonly TableCRDT[] {
    return Object.freeze([...tables].sort((left, right) => left.name.localeCompare(right.name)));
  }

  static rows(rows: Iterable<RowCRDT>): readonly RowCRDT[] {
    return Object.freeze([...rows].sort((left, right) => left.pk.localeCompare(right.pk)));
  }

  static fields<T>(fields: Iterable<readonly [string, T]>): readonly (readonly [string, T])[] {
    return Object.freeze([...fields].sort(([left], [right]) => left.localeCompare(right)));
  }

  static tableEntries<T>(tables: Iterable<readonly [TableName, T]>): readonly (readonly [TableName, T])[] {
    return Object.freeze([...tables].sort(([left], [right]) => left.localeCompare(right)));
  }

  static rowEntries<T>(rows: Iterable<readonly [RowId, T]>): readonly (readonly [RowId, T])[] {
    return Object.freeze([...rows].sort(([left], [right]) => left.localeCompare(right)));
  }
}
