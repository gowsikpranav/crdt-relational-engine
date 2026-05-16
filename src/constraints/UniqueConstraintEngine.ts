import type { RowId } from "../core/types.ts";
import { stableHash } from "../core/canonical.ts";
import { RowCRDT } from "../crdt/RowCRDT.ts";
import { TableCRDT } from "../crdt/TableCRDT.ts";
import { UniqueIndex, type UniqueConstraint, type UniqueIndexEntry } from "../indexes/UniqueIndex.ts";
import { ArbitrationEngine, compareConflictCandidates } from "./ArbitrationEngine.ts";
import { ConflictDetector } from "./ConflictDetector.ts";
import type { ConflictMetadata } from "./ConflictMetadata.ts";

export interface UniqueRowDecision {
  readonly rowId: RowId;
  readonly conflict: boolean;
  readonly constraints: readonly string[];
  readonly metadata?: ConflictMetadata;
}

export interface UniqueConstraintResult {
  readonly indexes: readonly UniqueIndex[];
  readonly winners: ReadonlyMap<string, RowCRDT>;
  readonly losers: ReadonlyMap<string, RowCRDT>;
  readonly conflictMetadata: ReadonlyMap<RowId, ConflictMetadata>;
  readonly rowDecisions: ReadonlyMap<RowId, UniqueRowDecision>;
  readonly resultHash: string;
}

export class UniqueConstraintEngine {
  static evaluate(
    table: TableCRDT,
    constraints: readonly UniqueConstraint[],
  ): UniqueConstraintResult {
    // Uniqueness repair is derived after CRDT merge. Offline writes are never
    // rejected locally because a replica cannot know the global unique-key set.
    const indexes: UniqueIndex[] = [];
    const loserConstraints = new Map<RowId, Set<string>>();
    const conflictMetadata = new Map<RowId, ConflictMetadata>();

    for (const constraint of canonicalConstraintsForTable(constraints, table.name)) {
      const index = UniqueConstraintEngine.buildIndex(table, constraint);
      indexes.push(index);

      for (const entry of index.entries.values()) {
        for (const loserRowId of entry.loserRowIds) {
          const current = loserConstraints.get(loserRowId) ?? new Set<string>();
          current.add(constraint.name);
          loserConstraints.set(loserRowId, current);
          const metadata = entry.conflicts[loserRowId];

          if (metadata) {
            conflictMetadata.set(loserRowId, Object.freeze({
              rowId: loserRowId,
              ...metadata,
              constraint: constraint.name,
              key: entry.key,
              keyHash: entry.keyHash,
            }));
          }
        }
      }
    }

    const winners = new Map<string, RowCRDT>();
    const losers = new Map<string, RowCRDT>();
    const rowDecisions = new Map<RowId, UniqueRowDecision>();

    for (const row of table.visibleRows()) {
      const constraintsForRow = [...(loserConstraints.get(row.pk) ?? new Set<string>())].sort();
      const conflict = constraintsForRow.length > 0;
      const metadata = conflictMetadata.get(row.pk);

      rowDecisions.set(row.pk, Object.freeze({
        rowId: row.pk,
        conflict,
        constraints: constraintsForRow,
        ...(metadata ? { metadata } : {}),
      }));

      if (conflict) {
        losers.set(row.pk, row);
      } else {
        winners.set(row.pk, row);
      }
    }

    return Object.freeze({
      indexes: Object.freeze(indexes),
      winners,
      losers,
      conflictMetadata,
      rowDecisions,
      resultHash: stableHash({
        conflicts: [...conflictMetadata.entries()].sort(([left], [right]) => left.localeCompare(right)),
        indexes: indexes.map((index) => index.indexHash),
        losers: [...losers.keys()].sort(),
        winners: [...winners.keys()].sort(),
      }),
    });
  }

  static buildIndex(table: TableCRDT, constraint: UniqueConstraint): UniqueIndex {
    const candidates = ConflictDetector.readUniqueCandidates(table, constraint);
    const conflicts = ConflictDetector.detectDuplicates(table, constraint);
    const decisions = new Map(conflicts.map((conflict) => [conflict.key, ArbitrationEngine.arbitrate(conflict)]));
    const groups = new Map<string, typeof candidates>();

    for (const candidate of candidates) {
      const group = groups.get(candidate.key) ?? [];
      groups.set(candidate.key, [...group, candidate]);
    }

    const entries = new Map<string, UniqueIndexEntry>();

    for (const [key, groupCandidates] of [...groups.entries()].sort(([left], [right]) => left.localeCompare(right))) {
      const ranked = [...groupCandidates].sort(compareConflictCandidates);
      const winner = ranked[0];
      const decision = decisions.get(key);
      const loserRowIds = (decision?.losers ?? ranked.slice(1)).map((candidate) => candidate.rowId).sort();
      const candidateRowIds = ranked.map((candidate) => candidate.rowId).sort();
      const conflictRecords: Record<RowId, {
        readonly conflicted: true;
        readonly conflict_reason: "duplicate_email";
        readonly loses_to: RowId;
      }> = {};

      for (const metadata of decision?.metadata ?? []) {
        conflictRecords[metadata.rowId] = Object.freeze({
          conflicted: metadata.conflicted,
          conflict_reason: metadata.conflict_reason,
          loses_to: metadata.loses_to,
        });
      }

      entries.set(key, Object.freeze({
        key,
        keyHash: stableHash(key),
        values: winner.values,
        winnerRowId: (decision?.winner ?? winner).rowId,
        loserRowIds,
        candidateRowIds,
        conflicts: Object.freeze(conflictRecords),
      }));
    }

    return new UniqueIndex(constraint, entries);
  }
}

function canonicalConstraintsForTable(
  constraints: readonly UniqueConstraint[],
  tableName: string,
): readonly UniqueConstraint[] {
  return Object.freeze(
    constraints
      .filter((item) => item.table === tableName)
      .sort((left, right) => {
        const byName = left.name.localeCompare(right.name);

        if (byName !== 0) {
          return byName;
        }

        const byTable = left.table.localeCompare(right.table);

        if (byTable !== 0) {
          return byTable;
        }

        return left.columns.join("\u0000").localeCompare(right.columns.join("\u0000"));
      }),
  );
}
