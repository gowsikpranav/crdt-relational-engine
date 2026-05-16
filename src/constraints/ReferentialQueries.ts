import type { ScalarValue } from "../core/types.ts";
import type { RowCRDT } from "../crdt/RowCRDT.ts";
import type { FKManagerResult } from "./FKManager.ts";
import type { ReferentialRow } from "./FKMetadata.ts";

export interface ReferentialQueryOptions {
  readonly includeDeleted?: boolean;
}

export class ReferentialQueries {
  static selectChildren(result: FKManagerResult): readonly ReferentialRow[] {
    return Object.freeze(
      [...result.childRows.values()]
        .sort((left, right) => left.pk.localeCompare(right.pk))
        .map(toReferentialRow),
    );
  }

  static selectReferencedParents(
    result: FKManagerResult,
    options: ReferentialQueryOptions = {},
  ): readonly ReferentialRow[] {
    const rows = [
      ...result.liveParentRows.values(),
      ...(options.includeDeleted ? result.tombstonedParentRows.values() : []),
    ];

    return Object.freeze(rows.sort((left, right) => left.pk.localeCompare(right.pk)).map(toReferentialRow));
  }

  static selectRows(
    rows: Iterable<RowCRDT>,
    options: ReferentialQueryOptions = {},
  ): readonly ReferentialRow[] {
    return Object.freeze(
      [...rows]
        .filter((row) => options.includeDeleted || !row.isDeleted())
        .sort((left, right) => left.pk.localeCompare(right.pk))
        .map(toReferentialRow),
    );
  }
}

function toReferentialRow(row: RowCRDT): ReferentialRow {
  return Object.freeze({
    table: row.table,
    rowId: row.pk,
    values: row.values() as Readonly<Record<string, ScalarValue>>,
    tombstone: row.tombstone
      ? Object.freeze({
        deleted: true,
        deleted_ts: row.tombstone.deleted_ts,
      })
      : undefined,
    rowHash: row.rowHash,
  });
}
