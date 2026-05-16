import type { ColumnName, ScalarValue, TableName } from "../core/types.ts";
import type { UniqueConstraint } from "../indexes/UniqueIndex.ts";
import type { ParsedCreateIndex, ParsedCreateTable } from "./SQLParser.ts";

export interface TableMetadata {
  readonly name: TableName;
  readonly columns: readonly ColumnName[];
  readonly primaryKey: readonly ColumnName[];
  readonly unique: readonly ColumnName[];
}

export interface IndexMetadata {
  readonly name: string;
  readonly table: TableName;
  readonly columns: readonly ColumnName[];
  readonly unique: boolean;
}

export class SchemaManager {
  private readonly tables = new Map<TableName, TableMetadata>();
  private readonly indexes = new Map<string, IndexMetadata>();

  createTable(command: ParsedCreateTable): void {
    this.tables.set(command.table, Object.freeze({
      name: command.table,
      columns: Object.freeze(command.columns.map((column) => column.name)),
      primaryKey: command.primaryKey,
      unique: command.unique,
    }));
  }

  createIndex(command: ParsedCreateIndex): void {
    this.indexes.set(command.name, Object.freeze({
      name: command.name,
      table: command.table,
      columns: command.columns,
      unique: command.unique,
    }));
  }

  primaryKeyFor(table: TableName): ColumnName {
    return this.tables.get(table)?.primaryKey[0] ?? "id";
  }

  rowIdFor(table: TableName, values: Readonly<Record<ColumnName, ScalarValue>>): string {
    const primaryKey = this.primaryKeyFor(table);
    const value = values[primaryKey];

    if (value === undefined || value === null) {
      throw new Error(`${table} requires primary key column ${primaryKey}`);
    }

    return String(value);
  }

  columnsForInsert(table: TableName): readonly ColumnName[] {
    const columns = this.tables.get(table)?.columns;

    if (!columns || columns.length === 0) {
      throw new Error(`${table} schema is required for INSERT without column list`);
    }

    return columns;
  }

  uniqueConstraintsFor(table: TableName): readonly UniqueConstraint[] {
    const fromTable = (this.tables.get(table)?.unique ?? []).map((column): UniqueConstraint => Object.freeze({
      name: `${table}.${column}`,
      table,
      columns: Object.freeze([column]),
    }));
    const fromIndexes = [...this.indexes.values()]
      .filter((index) => index.table === table && index.unique)
      .map((index): UniqueConstraint => Object.freeze({
        name: index.name,
        table,
        columns: index.columns,
      }));

    return Object.freeze([...fromTable, ...fromIndexes].sort((left, right) => left.name.localeCompare(right.name)));
  }

  table(table: TableName): TableMetadata | undefined {
    return this.tables.get(table);
  }

  listTables(): readonly TableMetadata[] {
    return Object.freeze([...this.tables.values()].sort((left, right) => left.name.localeCompare(right.name)));
  }

  listIndexes(): readonly IndexMetadata[] {
    return Object.freeze([...this.indexes.values()].sort((left, right) => left.name.localeCompare(right.name)));
  }

  index(name: string): IndexMetadata | undefined {
    return this.indexes.get(name);
  }
}
