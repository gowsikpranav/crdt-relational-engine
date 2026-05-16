import type { Operation, RowId, TableName } from "../core/types.ts";
import { stableHash } from "../core/canonical.ts";
import { RowCRDT } from "./RowCRDT.ts";

export class TableCRDT {
  readonly name: TableName;
  readonly rows: ReadonlyMap<RowId, RowCRDT>;
  readonly tableHash: string;

  constructor(
    name: TableName,
    rows: ReadonlyMap<RowId, RowCRDT> = new Map(),
  ) {
    this.name = name;
    this.rows = rows;
    this.tableHash = stableHash({
      name,
      rows: [...rows.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([pk, row]) => [pk, row.rowHash]),
    });
    Object.freeze(this);
  }

  static empty(name: TableName): TableCRDT {
    return new TableCRDT(name);
  }

  apply(operation: Operation): TableCRDT {
    if (operation.table !== this.name) {
      return this;
    }

    const rows = new Map(this.rows);
    const current = rows.get(operation.pk) ?? RowCRDT.empty(this.name, operation.pk);
    rows.set(operation.pk, current.apply(operation));

    return new TableCRDT(this.name, rows);
  }

  merge(other: TableCRDT): TableCRDT {
    if (this.name !== other.name) {
      throw new Error("cannot merge different tables");
    }

    const rows = new Map<RowId, RowCRDT>();
    const pks = new Set([...this.rows.keys(), ...other.rows.keys()]);

    for (const pk of [...pks].sort()) {
      const left = this.rows.get(pk);
      const right = other.rows.get(pk);

      if (left && right) {
        rows.set(pk, left.merge(right));
      } else if (left) {
        rows.set(pk, left);
      } else if (right) {
        rows.set(pk, right);
      }
    }

    return new TableCRDT(this.name, rows);
  }

  get(pk: RowId): RowCRDT | undefined {
    return this.rows.get(pk);
  }

  visibleRows(): readonly RowCRDT[] {
    return Object.freeze(
      [...this.rows.values()]
        .filter((row) => !row.isDeleted())
        .sort((left, right) => left.pk.localeCompare(right.pk)),
    );
  }
}
