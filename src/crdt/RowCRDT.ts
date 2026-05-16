import type {
  ColumnName,
  LamportTimestamp,
  Operation,
  OperationKey,
  RowId,
  ScalarValue,
  TableName,
} from "../core/types.ts";
import { stableHash } from "../core/canonical.ts";
import { compareLamport } from "../core/ordering.ts";
import { LWWRegister } from "./LWWRegister.ts";

export interface RowTombstone {
  readonly deleted: true;
  readonly opId: OperationKey;
  readonly ts: LamportTimestamp;
  readonly deleted_ts: LamportTimestamp;
  readonly peerId: string;
}

export class RowCRDT {
  readonly table: TableName;
  readonly pk: RowId;
  readonly cells: ReadonlyMap<ColumnName, LWWRegister>;
  readonly tombstone: RowTombstone | undefined;
  readonly rowHash: string;

  constructor(
    table: TableName,
    pk: RowId,
    cells: ReadonlyMap<ColumnName, LWWRegister> = new Map(),
    tombstone?: RowTombstone,
  ) {
    this.table = table;
    this.pk = pk;
    this.cells = cells;
    this.tombstone = tombstone;
    this.rowHash = stableHash({
      table,
      pk,
      cells: [...cells.entries()].sort(([left], [right]) => left.localeCompare(right)),
      tombstone,
      visible: this.isVisibleFrom(cells, tombstone),
    });
    Object.freeze(this);
  }

  static empty(table: TableName, pk: RowId): RowCRDT {
    return new RowCRDT(table, pk);
  }

  apply(operation: Operation): RowCRDT {
    if (operation.table !== this.table || operation.pk !== this.pk) {
      return this;
    }

    if (operation.type === "delete") {
      return new RowCRDT(this.table, this.pk, this.cells, chooseTombstone(this.tombstone, {
        deleted: true,
        opId: operation.op_id,
        ts: operation.ts,
        deleted_ts: operation.ts,
        peerId: operation.peer_id,
      }));
    }

    const cells = new Map(this.cells);
    const next = LWWRegister.fromOperation(operation);
    const current = cells.get(operation.field);
    cells.set(operation.field, current ? current.merge(next) : next);

    return new RowCRDT(this.table, this.pk, cells, this.tombstone);
  }

  merge(other: RowCRDT): RowCRDT {
    if (this.table !== other.table || this.pk !== other.pk) {
      throw new Error("cannot merge different rows");
    }

    const cells = new Map<ColumnName, LWWRegister>();
    const fields = new Set([...this.cells.keys(), ...other.cells.keys()]);

    for (const field of [...fields].sort()) {
      const left = this.cells.get(field);
      const right = other.cells.get(field);

      if (left && right) {
        cells.set(field, left.merge(right));
      } else if (left) {
        cells.set(field, left);
      } else if (right) {
        cells.set(field, right);
      }
    }

    return new RowCRDT(
      this.table,
      this.pk,
      cells,
      chooseTombstone(this.tombstone, other.tombstone),
    );
  }

  isDeleted(): boolean {
    return !this.isVisibleFrom(this.cells, this.tombstone);
  }

  values(): Readonly<Record<ColumnName, ScalarValue>> {
    const values: Record<ColumnName, ScalarValue> = {};

    for (const [field, cell] of [...this.cells.entries()].sort(([left], [right]) => left.localeCompare(right))) {
      if (!this.tombstone || compareLamport(cell.ts, this.tombstone.ts) > 0) {
        values[field] = cell.value;
      }
    }

    return Object.freeze(values);
  }

  private isVisibleFrom(
    cells: ReadonlyMap<ColumnName, LWWRegister>,
    tombstone?: RowTombstone,
  ): boolean {
    if (!tombstone) {
      return true;
    }

    for (const cell of cells.values()) {
      if (compareLamport(cell.ts, tombstone.ts) > 0) {
        return true;
      }
    }

    return false;
  }
}

function chooseTombstone(
  left: RowTombstone | undefined,
  right: RowTombstone | undefined,
): RowTombstone | undefined {
  if (!left) {
    return right;
  }

  if (!right) {
    return left;
  }

  const timestampOrder = compareLamport(left.ts, right.ts);

  if (timestampOrder > 0) {
    return left;
  }

  if (timestampOrder < 0) {
    return right;
  }

  return left.opId <= right.opId ? left : right;
}
