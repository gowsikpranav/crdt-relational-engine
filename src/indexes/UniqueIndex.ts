import type { ColumnName, ConstraintName, RowId, ScalarValue, TableName } from "../core/types.ts";
import { canonicalize, stableHash } from "../core/canonical.ts";

export interface UniqueConstraint {
  readonly name: ConstraintName;
  readonly table: TableName;
  readonly columns: readonly ColumnName[];
}

export interface UniqueIndexEntry {
  readonly key: string;
  readonly keyHash: string;
  readonly values: readonly ScalarValue[];
  readonly winnerRowId: RowId;
  readonly loserRowIds: readonly RowId[];
  readonly candidateRowIds: readonly RowId[];
  readonly conflicts: Readonly<Record<RowId, {
    readonly conflicted: true;
    readonly conflict_reason: "duplicate_email";
    readonly loses_to: RowId;
  }>>;
}

export class UniqueIndex {
  readonly constraint: UniqueConstraint;
  readonly entries: ReadonlyMap<string, UniqueIndexEntry>;
  readonly indexHash: string;

  constructor(
    constraint: UniqueConstraint,
    entries: ReadonlyMap<string, UniqueIndexEntry> = new Map(),
  ) {
    this.constraint = constraint;
    this.entries = entries;
    this.indexHash = stableHash({
      constraint,
      entries: [...entries.entries()].sort(([left], [right]) => left.localeCompare(right)),
    });
    Object.freeze(this);
  }

  getByValues(values: readonly ScalarValue[]): UniqueIndexEntry | undefined {
    return this.entries.get(encodeUniqueKey(values));
  }
}

export function encodeUniqueKey(values: readonly ScalarValue[]): string {
  return canonicalize(values);
}
