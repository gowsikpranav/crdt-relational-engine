import { stableHash } from "../core/canonical.ts";
import type { ForeignKeySchema, RowId, ScalarValue, TableName } from "../core/types.ts";
import type { RowCRDT } from "../crdt/RowCRDT.ts";
import type { TableCRDT } from "../crdt/TableCRDT.ts";
import type { FKMetadata, ReferentialRow } from "./FKMetadata.ts";
import { ReferentialQueries } from "./ReferentialQueries.ts";
import { TombstoneResolver } from "./TombstoneResolver.ts";

export interface FKManagerResult {
  readonly policy: "TOMBSTONE";
  readonly metadata: ReadonlyMap<RowId, readonly FKMetadata[]>;
  readonly childRows: ReadonlyMap<RowId, RowCRDT>;
  readonly liveParentRows: ReadonlyMap<RowId, RowCRDT>;
  readonly tombstonedParentRows: ReadonlyMap<RowId, RowCRDT>;
  readonly missingReferences: ReadonlyMap<RowId, readonly FKMetadata[]>;
  readonly resultHash: string;
}

export interface ReferentialQueryOptions {
  readonly includeTombstonedParents?: boolean;
}

export class FKManager {
  static evaluate(
    childTable: TableCRDT,
    tables: ReadonlyMap<TableName, TableCRDT>,
    constraints: readonly ForeignKeySchema[],
  ): FKManagerResult {
    const applicable = constraints
      .filter((constraint) => constraint.table === childTable.name)
      .sort((left, right) => left.name.localeCompare(right.name));
    const metadata = new Map<RowId, FKMetadata[]>();
    const childRows = new Map<RowId, RowCRDT>();
    const liveParentRows = new Map<RowId, RowCRDT>();
    const tombstonedParentRows = new Map<RowId, RowCRDT>();
    const missingReferences = new Map<RowId, FKMetadata[]>();

    for (const childRow of childTable.visibleRows()) {
      childRows.set(childRow.pk, childRow);

      for (const constraint of applicable) {
        const childValues = TombstoneResolver.readKey(childRow, constraint.columns);

        if (!childValues) {
          continue;
        }

        const parent = TombstoneResolver.resolveParent(
          tables.get(constraint.parentTable),
          constraint,
          childValues,
        );
        const rowMetadata = TombstoneResolver.metadataFor(constraint, childRow, childValues, parent);
        const current = metadata.get(childRow.pk) ?? [];
        current.push(rowMetadata);
        metadata.set(childRow.pk, current);

        if (parent.state === "live" && parent.row) {
          liveParentRows.set(parent.row.pk, parent.row);
        } else if (parent.state === "tombstoned" && parent.row) {
          tombstonedParentRows.set(parent.row.pk, parent.row);
        } else {
          const missing = missingReferences.get(childRow.pk) ?? [];
          missing.push(rowMetadata);
          missingReferences.set(childRow.pk, missing);
        }
      }
    }

    const frozenMetadata = freezeMetadataMap(metadata);
    const frozenMissing = freezeMetadataMap(missingReferences);

    return Object.freeze({
      policy: "TOMBSTONE",
      metadata: frozenMetadata,
      childRows,
      liveParentRows,
      tombstonedParentRows,
      missingReferences: frozenMissing,
      resultHash: stableHash({
        childRows: [...childRows.keys()].sort(),
        liveParentRows: [...liveParentRows.keys()].sort(),
        metadata: [...frozenMetadata.entries()],
        missingReferences: [...frozenMissing.entries()],
        policy: "TOMBSTONE",
        tombstonedParentRows: [...tombstonedParentRows.entries()]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([rowId, row]) => [rowId, row.tombstone]),
      }),
    });
  }

  static queryChildren(result: FKManagerResult): readonly ReferentialRow[] {
    return ReferentialQueries.selectChildren(result);
  }

  static queryReferencedParents(
    result: FKManagerResult,
    options: ReferentialQueryOptions = {},
  ): readonly ReferentialRow[] {
    return ReferentialQueries.selectReferencedParents(result, options.includeTombstonedParents === undefined
      ? {}
      : { includeDeleted: options.includeTombstonedParents });
  }
}

function freezeMetadataMap(metadata: ReadonlyMap<RowId, readonly FKMetadata[]>): ReadonlyMap<RowId, readonly FKMetadata[]> {
  return new Map(
    [...metadata.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([rowId, values]) => [
        rowId,
        Object.freeze([...values].sort((left, right) => left.constraint.localeCompare(right.constraint))),
      ]),
  );
}
