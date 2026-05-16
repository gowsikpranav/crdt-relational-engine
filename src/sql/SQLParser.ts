import type { ColumnName, ScalarValue, TableName } from "../core/types.ts";

export type ParsedSQL =
  | ParsedCreateTable
  | ParsedCreateIndex
  | ParsedInsert
  | ParsedUpdate
  | ParsedDelete
  | ParsedSelect;

export interface ParsedCreateTable {
  readonly kind: "create_table";
  readonly table: TableName;
  readonly columns: readonly ColumnDefinition[];
  readonly primaryKey: readonly ColumnName[];
  readonly unique: readonly ColumnName[];
}

export interface ColumnDefinition {
  readonly name: ColumnName;
  readonly type: string;
}

export interface ParsedCreateIndex {
  readonly kind: "create_index";
  readonly name: string;
  readonly table: TableName;
  readonly columns: readonly ColumnName[];
  readonly unique: boolean;
}

export interface ParsedInsert {
  readonly kind: "insert";
  readonly table: TableName;
  readonly columns?: readonly ColumnName[];
  readonly values: readonly ScalarValue[];
}

export interface ParsedUpdate {
  readonly kind: "update";
  readonly table: TableName;
  readonly values: Readonly<Record<ColumnName, ScalarValue>>;
  readonly where: WhereClause;
}

export interface ParsedDelete {
  readonly kind: "delete";
  readonly table: TableName;
  readonly where: WhereClause;
}

export interface ParsedSelect {
  readonly kind: "select";
  readonly table: TableName;
  readonly columns: readonly ColumnName[] | "*";
  readonly where?: WhereClause;
}

export interface WhereClause {
  readonly column: ColumnName;
  readonly value: ScalarValue;
}

export class SQLParser {
  static parse(sql: string): ParsedSQL {
    const normalized = normalizeSql(sql);

    if (/^CREATE TABLE /i.test(normalized)) {
      return parseCreateTable(normalized);
    }

    if (/^CREATE (?:UNIQUE )?INDEX /i.test(normalized)) {
      return parseCreateIndex(normalized);
    }

    if (/^INSERT INTO /i.test(normalized)) {
      return parseInsert(normalized);
    }

    if (/^UPDATE /i.test(normalized)) {
      return parseUpdate(normalized);
    }

    if (/^DELETE FROM /i.test(normalized)) {
      return parseDelete(normalized);
    }

    if (/^SELECT /i.test(normalized)) {
      return parseSelect(normalized);
    }

    throw new Error(`unsupported SQL: ${normalized}`);
  }
}

function parseCreateTable(sql: string): ParsedCreateTable {
  const match = sql.match(/^CREATE TABLE (\w+) \((.+)\)$/i);

  if (!match) {
    throw new Error(`unsupported CREATE TABLE: ${sql}`);
  }

  const [, table, body] = match;
  const columns: ColumnDefinition[] = [];
  const primaryKey: ColumnName[] = [];
  const unique: ColumnName[] = [];

  for (const part of splitCsv(body)) {
    const tokens = part.trim().split(/\s+/);

    if (/^PRIMARY$/i.test(tokens[0]) && /^KEY$/i.test(tokens[1] ?? "")) {
      primaryKey.push(...readParenthesizedColumns(part));
      continue;
    }

    const [name, type = "TEXT"] = tokens;
    columns.push(Object.freeze({ name, type: type.toUpperCase() }));

    if (/\bPRIMARY\s+KEY\b/i.test(part)) {
      primaryKey.push(name);
    }

    if (/\bUNIQUE\b/i.test(part)) {
      unique.push(name);
    }
  }

  return Object.freeze({
    kind: "create_table",
    table,
    columns: Object.freeze(columns),
    primaryKey: Object.freeze(primaryKey.length > 0 ? primaryKey : ["id"]),
    unique: Object.freeze(unique),
  });
}

function parseCreateIndex(sql: string): ParsedCreateIndex {
  const match = sql.match(/^CREATE (UNIQUE )?INDEX (\w+) ON (\w+)\s*\(([^)]+)\)$/i);

  if (!match) {
    throw new Error(`unsupported CREATE INDEX: ${sql}`);
  }

  const [, uniqueText, name, table, columnsText] = match;

  return Object.freeze({
    kind: "create_index",
    name,
    table,
    columns: Object.freeze(splitCsv(columnsText).map((column) => column.trim())),
    unique: uniqueText !== undefined,
  });
}

function parseInsert(sql: string): ParsedInsert {
  const match = sql.match(/^INSERT INTO (\w+)(?: \(([^)]+)\))? VALUES \((.+)\)$/i);

  if (!match) {
    throw new Error(`unsupported INSERT: ${sql}`);
  }

  const [, table, columnsText, valuesText] = match;
  const columns = columnsText ? splitCsv(columnsText).map((column) => column.trim()) : undefined;
  const values = splitCsv(valuesText).map(parseSqlValue);

  if (columns && columns.length !== values.length) {
    throw new Error("INSERT column/value count mismatch");
  }

  return Object.freeze({
    kind: "insert",
    table,
    ...(columns ? { columns: Object.freeze(columns) } : {}),
    values: Object.freeze(values),
  });
}

function parseUpdate(sql: string): ParsedUpdate {
  const match = sql.match(/^UPDATE (\w+) SET (.+) WHERE (.+)$/i);

  if (!match) {
    throw new Error(`unsupported UPDATE: ${sql}`);
  }

  const [, table, assignmentsText, whereText] = match;
  const values: Record<ColumnName, ScalarValue> = {};

  for (const assignment of splitCsv(assignmentsText)) {
    const assignmentMatch = assignment.match(/^(\w+)\s*=\s*(.+)$/);

    if (!assignmentMatch) {
      throw new Error(`unsupported UPDATE assignment: ${assignment}`);
    }

    values[assignmentMatch[1]] = parseSqlValue(assignmentMatch[2]);
  }

  return Object.freeze({
    kind: "update",
    table,
    values: Object.freeze(values),
    where: parseWhere(whereText),
  });
}

function parseDelete(sql: string): ParsedDelete {
  const match = sql.match(/^DELETE FROM (\w+) WHERE (.+)$/i);

  if (!match) {
    throw new Error(`unsupported DELETE: ${sql}`);
  }

  return Object.freeze({
    kind: "delete",
    table: match[1],
    where: parseWhere(match[2]),
  });
}

function parseSelect(sql: string): ParsedSelect {
  const match = sql.match(/^SELECT (.+) FROM (\w+)(?: WHERE (.+))?$/i);

  if (!match) {
    throw new Error(`unsupported SELECT: ${sql}`);
  }

  const [, columnsText, table, whereText] = match;

  return Object.freeze({
    kind: "select",
    table,
    columns: columnsText.trim() === "*" ? "*" : Object.freeze(splitCsv(columnsText).map((column) => column.trim())),
    ...(whereText ? { where: parseWhere(whereText) } : {}),
  });
}

function parseWhere(text: string): WhereClause {
  const match = text.match(/^(\w+)\s*=\s*(.+)$/);

  if (!match) {
    throw new Error(`unsupported WHERE clause: ${text}`);
  }

  return Object.freeze({
    column: match[1],
    value: parseSqlValue(match[2]),
  });
}

function readParenthesizedColumns(text: string): readonly ColumnName[] {
  const match = text.match(/\(([^)]+)\)/);
  return Object.freeze(match ? splitCsv(match[1]).map((column) => column.trim()) : []);
}

function normalizeSql(sql: string): string {
  return sql.replace(/;$/, "").replace(/\s+/g, " ").trim();
}

function splitCsv(text: string): readonly string[] {
  return text.match(/'[^']*(?:''[^']*)*'|[^,]+/g)?.map((part) => part.trim()) ?? [];
}

function parseSqlValue(text: string): ScalarValue {
  const trimmed = text.trim();

  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }

  if (trimmed.toLowerCase() === "null") {
    return null;
  }

  if (trimmed.toLowerCase() === "true") {
    return true;
  }

  if (trimmed.toLowerCase() === "false") {
    return false;
  }

  const number = Number(trimmed);
  return Number.isNaN(number) ? trimmed : number;
}
