import { LamportClock } from "../crdt/LamportClock.ts";
import { MergeEngine } from "../crdt/MergeEngine.ts";
import { OperationLog } from "../storage/OperationLog.ts";
import type { PeerId, RowId, ScalarValue, TableName } from "../core/types.ts";
import { IndexManager, type SQLIndexSnapshot } from "./IndexManager.ts";
import { QueryExecutor, type SQLExecutionResult } from "./QueryExecutor.ts";
import { SchemaManager } from "./SchemaManager.ts";
import { SelectEngine, type SQLRow } from "./SelectEngine.ts";
import { SQLParser } from "./SQLParser.ts";

export class ExecutionLayer {
  readonly peerId: PeerId;
  readonly schema: SchemaManager;
  private readonly clock: LamportClock;
  private readonly executor: QueryExecutor;

  constructor(peerId: PeerId, log: OperationLog = new OperationLog(), schema: SchemaManager = new SchemaManager()) {
    this.peerId = peerId;
    this.schema = schema;
    this.clock = new LamportClock(peerId);
    this.executor = new QueryExecutor(peerId, this.clock, schema, log);
  }

  execute(sql: string): SQLExecutionResult {
    return this.executor.execute(SQLParser.parse(sql));
  }

  query(sql: string): readonly SQLRow[] {
    const result = this.execute(sql);

    if (result.kind !== "rows") {
      throw new Error(`SQL did not return rows: ${sql}`);
    }

    return result.rows;
  }

  syncWith(other: ExecutionLayer): void {
    const merged = MergeEngine.mergeLogs(this.getOperationLog(), other.getOperationLog());
    this.executor.replaceLog(merged);
    other.executor.replaceLog(merged);
  }

  getOperationLog(): OperationLog {
    return this.executor.getOperationLog();
  }

  selectOne(table: TableName, pk: RowId): Readonly<Record<string, ScalarValue>> {
    return SelectEngine.select(
      MergeEngine.fromLog(table, this.getOperationLog()),
      {
        kind: "select",
        table,
        columns: "*",
        where: {
          column: this.schema.primaryKeyFor(table),
          value: pk,
        },
      },
      this.schema.uniqueConstraintsFor(table),
    )[0] ?? {};
  }

  rebuildIndex(name: string): SQLIndexSnapshot {
    const index = this.schema.index(name);

    if (!index) {
      throw new Error(`unknown index: ${name}`);
    }

    return IndexManager.rebuild(index, MergeEngine.fromLog(index.table, this.getOperationLog()));
  }
}
