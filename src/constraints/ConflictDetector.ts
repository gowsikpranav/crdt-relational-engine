import type { ColumnName, ScalarValue } from "../core/types.ts";
import { stableHash } from "../core/canonical.ts";
import type { LWWRegister } from "../crdt/LWWRegister.ts";
import type { RowCRDT } from "../crdt/RowCRDT.ts";
import type { TableCRDT } from "../crdt/TableCRDT.ts";
import { encodeUniqueKey, type UniqueConstraint } from "../indexes/UniqueIndex.ts";
import type { ConflictCandidate, DuplicateConflict } from "./ConflictMetadata.ts";

export class ConflictDetector {
  static groupRowsByUniqueKey(
    table: TableCRDT,
    constraint: UniqueConstraint,
  ): ReadonlyMap<string, readonly RowCRDT[]> {
    const rowsByUniqueKey = new Map<string, RowCRDT[]>();

    for (const row of table.visibleRows()) {
      const candidate = readCandidate(row, constraint.columns);

      if (!candidate) {
        continue;
      }

      const key = encodeUniqueKey(candidate.values);
      const rows = rowsByUniqueKey.get(key) ?? [];
      rows.push(row);
      rowsByUniqueKey.set(key, rows);
    }

    return new Map(
      [...rowsByUniqueKey.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, rows]) => [
          key,
          Object.freeze([...rows].sort((left, right) => left.pk.localeCompare(right.pk))),
        ]),
    );
  }

  static detectDuplicates(
    table: TableCRDT,
    constraint: UniqueConstraint,
  ): readonly DuplicateConflict[] {
    const rowsByUniqueKey = ConflictDetector.groupRowsByUniqueKey(table, constraint);

    return Object.freeze(
      [...rowsByUniqueKey.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .filter(([, rows]) => rows.length > 1)
        .map(([key, rows]) => {
          const candidates = rows
            .map((row) => createConflictCandidate(row, constraint, key))
            .filter((candidate): candidate is ConflictCandidate => candidate !== undefined)
            .sort((left, right) => left.rowId.localeCompare(right.rowId));

          return Object.freeze({
            constraint,
            key,
            keyHash: stableHash(key),
            values: candidates[0].values,
            candidates: Object.freeze(candidates),
          });
        }),
    );
  }

  static readUniqueCandidates(
    table: TableCRDT,
    constraint: UniqueConstraint,
  ): readonly ConflictCandidate[] {
    const rowsByUniqueKey = ConflictDetector.groupRowsByUniqueKey(table, constraint);
    const candidates: ConflictCandidate[] = [];

    for (const [key, rows] of rowsByUniqueKey.entries()) {
      for (const row of rows) {
        const candidate = createConflictCandidate(row, constraint, key);

        if (candidate) {
          candidates.push(candidate);
        }
      }
    }

    return Object.freeze(candidates.sort((left, right) => {
      const byKey = left.key.localeCompare(right.key);
      return byKey === 0 ? left.rowId.localeCompare(right.rowId) : byKey;
    }));
  }
}

function createConflictCandidate(
  row: RowCRDT,
  constraint: UniqueConstraint,
  key: string,
): ConflictCandidate | undefined {
  const candidate = readCandidate(row, constraint.columns);

  if (!candidate) {
    return undefined;
  }

  return Object.freeze({
    row,
    rowId: row.pk,
    key,
    keyHash: stableHash(key),
    values: candidate.values,
    timestamp: candidate.register.ts,
  });
}

interface ReadCandidateResult {
  readonly values: readonly ScalarValue[];
  readonly register: LWWRegister;
}

function readCandidate(row: RowCRDT, columns: readonly ColumnName[]): ReadCandidateResult | undefined {
  const values: ScalarValue[] = [];
  let rankRegister: LWWRegister | undefined;

  for (const column of columns) {
    const register = row.cells.get(column);

    if (!register || register.value === null) {
      return undefined;
    }

    values.push(register.value);
    rankRegister ??= register;
  }

  if (!rankRegister) {
    return undefined;
  }

  return Object.freeze({
    values,
    register: rankRegister,
  });
}
