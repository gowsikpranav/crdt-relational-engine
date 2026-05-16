import type { LamportTimestamp, ScalarValue } from "../core/types.ts";
import type { RowCRDT } from "../crdt/RowCRDT.ts";
import type { TableCRDT } from "../crdt/TableCRDT.ts";
import type { LWWRegister } from "../crdt/LWWRegister.ts";
import { CanonicalSerializer, type CanonicalJson } from "./CanonicalSerializer.ts";
import { HashEngine } from "./HashEngine.ts";
import { StableSorter } from "./StableSorter.ts";

export interface CanonicalCellSnapshot {
  readonly field: string;
  readonly value: ScalarValue;
  readonly ts: CanonicalTimestampSnapshot;
  readonly valueHash: string;
}

export interface CanonicalTimestampSnapshot {
  readonly counter: number;
  readonly peerId: string;
}

export interface CanonicalTombstoneSnapshot {
  readonly deleted: true;
  readonly deleted_ts: CanonicalTimestampSnapshot;
  readonly opId: string;
  readonly peerId: string;
  readonly ts: CanonicalTimestampSnapshot;
}

export interface CanonicalRowSnapshot {
  readonly pk: string;
  readonly cells: readonly CanonicalCellSnapshot[];
  readonly tombstone?: CanonicalTombstoneSnapshot;
}

export interface CanonicalTableSnapshot {
  readonly name: string;
  readonly rows: readonly CanonicalRowSnapshot[];
}

export interface CanonicalSnapshot {
  readonly tables: readonly CanonicalTableSnapshot[];
}

export interface BuiltSnapshot {
  readonly state: CanonicalSnapshot;
  readonly canonicalJson: string;
  readonly hash: string;
}

export class SnapshotBuilder {
  static build(tables: Iterable<TableCRDT>): BuiltSnapshot {
    const state = SnapshotBuilder.state(tables);
    const canonicalJson = CanonicalSerializer.serialize(state as unknown as CanonicalJson);

    return Object.freeze({
      state,
      canonicalJson,
      hash: HashEngine.sha256(canonicalJson),
    });
  }

  static state(tables: Iterable<TableCRDT>): CanonicalSnapshot {
    return Object.freeze({
      tables: Object.freeze(StableSorter.tables(tables).map((table) => SnapshotBuilder.table(table))),
    });
  }

  static table(table: TableCRDT): CanonicalTableSnapshot {
    return Object.freeze({
      name: table.name,
      rows: Object.freeze(StableSorter.rows(table.rows.values()).map((row) => SnapshotBuilder.row(row))),
    });
  }

  static row(row: RowCRDT): CanonicalRowSnapshot {
    const base = {
      pk: row.pk,
      cells: Object.freeze(
        StableSorter.fields(row.cells.entries()).map(([field, register]) => SnapshotBuilder.cell(field, register)),
      ),
    };

    return Object.freeze(row.tombstone
      ? {
        ...base,
        tombstone: Object.freeze({
          deleted: true as const,
          deleted_ts: SnapshotBuilder.timestamp(row.tombstone.deleted_ts),
          opId: row.tombstone.opId,
          peerId: row.tombstone.peerId,
          ts: SnapshotBuilder.timestamp(row.tombstone.ts),
        }),
      }
      : base);
  }

  private static cell(field: string, register: LWWRegister): CanonicalCellSnapshot {
    return Object.freeze({
      field,
      value: register.value,
      ts: SnapshotBuilder.timestamp(register.ts),
      valueHash: register.valueHash,
    });
  }

  private static timestamp(timestamp: LamportTimestamp): CanonicalTimestampSnapshot {
    return Object.freeze({
      counter: timestamp.counter,
      peerId: timestamp.peerId,
    });
  }
}
