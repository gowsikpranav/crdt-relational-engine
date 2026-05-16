import type { PeerId, RowId, ScalarValue, TableName } from "../core/types.ts";
import { UniqueConstraintEngine } from "../constraints/UniqueConstraintEngine.ts";
import { MergeEngine } from "../crdt/MergeEngine.ts";
import type { CanonicalJson } from "../hash/CanonicalSerializer.ts";
import { HashEngine } from "../hash/HashEngine.ts";
import { ExecutionLayer } from "../sql/ExecutionLayer.ts";
import type { SQLExecutionResult } from "../sql/QueryExecutor.ts";

type RowObject = Readonly<Record<string, ScalarValue>>;
type SnapshotState = Readonly<Record<string, readonly RowObject[]>> & CanonicalJson;

export class Database {
  readonly peerId: PeerId;
  private readonly executionLayer: ExecutionLayer;

  constructor(peerId: PeerId) {
    this.peerId = peerId;
    this.executionLayer = new ExecutionLayer(peerId);
  }

  execute(sql: string): SQLExecutionResult {
    return this.executionLayer.execute(sql);
  }

  query(sql: string): readonly RowObject[] {
    return this.executionLayer.query(sql);
  }

  syncWith(other: Database): void {
    this.executionLayer.syncWith(other.executionLayer);
  }

  snapshotHash(): string {
    return HashEngine.hashCanonical(this.snapshotState());
  }

  snapshotState(): SnapshotState {
    const state: Record<string, readonly RowObject[]> = {};

    for (const table of this.executionLayer.schema.listTables()) {
      const primaryKey = this.executionLayer.schema.primaryKeyFor(table.name);
      const crdt = MergeEngine.fromLog(table.name, this.executionLayer.getOperationLog());
      const uniqueConstraints = this.executionLayer.schema.uniqueConstraintsFor(table.name);
      const activeRowIds = uniqueConstraints.length > 0
        ? UniqueConstraintEngine.evaluate(crdt, uniqueConstraints).winners
        : undefined;

      state[table.name] = Object.freeze(
        [...crdt.rows.values()]
          .filter((row) => !row.tombstone)
          .filter((row) => !activeRowIds || activeRowIds.has(row.pk))
          .map((row): RowObject => ({
            id: row.pk,
            ...row.values(),
          }))
          .sort((left, right) => String(left[primaryKey] ?? "").localeCompare(String(right[primaryKey] ?? ""))),
      );
    }

    return Object.freeze(state);
  }

  selectOne(table: TableName, pk: RowId): RowObject {
    return this.executionLayer.selectOne(table, pk);
  }
}
