import { quoteIdent, sqlLiteral } from './quote.js';
import type { Column, Table } from './types.ts';

export interface DataAssessment {
  eligible: boolean;
  reason?: 'no_primary_key' | 'schema_mismatch';
  writeColumns: string[];
}

export interface DataChange {
  id: string;
  action: 'insert' | 'update' | 'delete';
  defaultChecked: boolean;
  primaryKey: Record<string, unknown>;
  values: Record<string, unknown>;
}

export interface DataRowInput {
  action: 'insert' | 'update' | 'delete';
  primaryKey: Record<string, unknown>;
  values: Record<string, unknown>;
}

export function assessDataTable(source: Table, target: Table): DataAssessment {
  const rejected = (reason: DataAssessment['reason']): DataAssessment => ({ eligible: false, reason, writeColumns: [] });
  if (source.primaryKey.length === 0 || target.primaryKey.length === 0) return rejected('no_primary_key');
  if (source.primaryKey.some((name) => columnByName(source, name)?.generatedSql) || target.primaryKey.some((name) => columnByName(target, name)?.generatedSql)) {
    return rejected('schema_mismatch');
  }
  if (source.primaryKey.join('\0') !== target.primaryKey.join('\0')) return rejected('schema_mismatch');
  for (const name of source.primaryKey) {
    const left = columnByName(source, name);
    const right = columnByName(target, name);
    if (!left || !right || !sameStoredColumn(left, right)) return rejected('schema_mismatch');
  }

  const sourceOrdinary = ordinaryColumns(source);
  const targetOrdinary = ordinaryColumns(target);
  if (sourceOrdinary.map((column) => column.name).join('\0') !== targetOrdinary.map((column) => column.name).join('\0')) {
    return rejected('schema_mismatch');
  }
  for (const column of sourceOrdinary) {
    const other = columnByName(target, column.name);
    if (!other || !sameStoredColumn(column, other)) return rejected('schema_mismatch');
  }
  const primary = new Set(source.primaryKey);
  return {
    eligible: true,
    writeColumns: sourceOrdinary.filter((column) => !primary.has(column.name)).map((column) => column.name),
  };
}

export function diffDataRows(input: {
  primaryKey: string[];
  writeColumns: string[];
  sourceRows: Record<string, unknown>[];
  targetRows: Record<string, unknown>[];
}): DataChange[] {
  const targetByKey = new Map(input.targetRows.map((row) => [keyOf(input.primaryKey, row), row]));
  const sourceKeys = new Set<string>();
  const changes: DataChange[] = [];
  for (const row of input.sourceRows) {
    const key = keyOf(input.primaryKey, row);
    sourceKeys.add(key);
    const current = targetByKey.get(key);
    if (!current) {
      changes.push(change('insert', input.primaryKey, row));
      continue;
    }
    if (input.writeColumns.some((column) => !sameValue(row[column], current[column]))) {
      changes.push(change('update', input.primaryKey, row));
    }
  }
  for (const row of input.targetRows) {
    if (!sourceKeys.has(keyOf(input.primaryKey, row))) changes.push(change('delete', input.primaryKey, row));
  }
  return changes;
}

export function buildDataStatements(input: {
  table: string;
  primaryKey: string[];
  columns: string[];
  rows: DataRowInput[];
}): { changes: DataChange[]; statements: (selected: ReadonlySet<string>, options?: { batchSize?: number; maxPacketBytes?: number }) => string[] } {
  const changes: DataChange[] = input.rows.map((row, index) => ({
    id: `${row.action}:${index}`,
    action: row.action,
    defaultChecked: row.action !== 'delete',
    primaryKey: row.primaryKey,
    values: row.values,
  }));
  return {
    changes,
    statements(selected, options) {
      const batchSize = options?.batchSize ?? 500;
      const maxPacketBytes = options?.maxPacketBytes ?? 1_000_000;
      const chosen = changes.filter((change) => selected.has(change.id));
      const inserts = chosen.filter((change) => change.action === 'insert');
      const updates = chosen.filter((change) => change.action === 'update');
      const deletes = chosen.filter((change) => change.action === 'delete');
      return [
        ...batchInserts(input.table, input.columns, inserts, batchSize, maxPacketBytes),
        ...updates.map((change) => updateSql(input.table, input.primaryKey, input.columns, change)),
        ...deletes.map((change) => deleteSql(input.table, input.primaryKey, change)),
      ];
    },
  };
}

export function orderTablesForData(tables: { name: string; references: string[] }[], mode: 'write' | 'delete'): string[] {
  const names = tables.map((table) => table.name);
  const present = new Set(names);
  const incoming = new Map<string, number>(names.map((name) => [name, 0]));
  const children = new Map<string, string[]>(names.map((name) => [name, []]));
  for (const table of tables) {
    for (const parent of table.references) {
      if (!present.has(parent) || parent === table.name) continue;
      children.get(parent)?.push(table.name);
      incoming.set(table.name, (incoming.get(table.name) ?? 0) + 1);
    }
  }
  const pending = [...names];
  const ordered: string[] = [];
  while (pending.length > 0) {
    const ready = pending.filter((name) => (incoming.get(name) ?? 0) === 0).sort();
    const next = ready.length > 0 ? ready : [...pending].sort();
    for (const name of next) {
      ordered.push(name);
      pending.splice(pending.indexOf(name), 1);
      for (const child of children.get(name) ?? []) incoming.set(child, (incoming.get(child) ?? 1) - 1);
    }
    if (ready.length === 0) break;
  }
  return mode === 'delete' ? ordered.reverse() : ordered;
}

export function chunkChecksumSql(input: {
  table: string;
  primaryKey: string[];
  columns: { name: string; binary: boolean }[];
  after: unknown[] | null;
  limit: number;
}): string {
  const row = `CONCAT_WS('#', ${input.columns.map((column) => columnExpr(column)).join(', ')})`;
  const where = input.after && input.after.length > 0
    ? ` WHERE ${input.primaryKey.map((name, index) => `${quoteIdent(name)} > ${sqlLiteral(input.after?.[index])}`).join(' AND ')}`
    : '';
  const order = input.primaryKey.map(quoteIdent).join(', ');
  return [
    `SELECT BIT_XOR(CAST(CONV(SUBSTRING(MD5(${row}), 1, 16), 16, 10) AS UNSIGNED)) AS hi,`,
    `BIT_XOR(CAST(CONV(SUBSTRING(MD5(${row}), 17, 16), 16, 10) AS UNSIGNED)) AS lo`,
    `FROM ${quoteIdent(input.table)}${where}`,
    `ORDER BY ${order}`,
    `LIMIT ${input.limit}`,
  ].join(' ');
}

function columnExpr(column: { name: string; binary: boolean }): string {
  const value = column.binary ? `HEX(${quoteIdent(column.name)})` : `CONCAT(CHAR_LENGTH(${quoteIdent(column.name)}), ':', ${quoteIdent(column.name)})`;
  return `IF(${quoteIdent(column.name)} IS NULL, 'NULL', ${value})`;
}

function ordinaryColumns(table: Table): Column[] {
  return [...table.columns]
    .filter((column) => !column.generatedSql)
    .sort((a, b) => a.ordinal - b.ordinal);
}

function sameStoredColumn(source: Column, target: Column): boolean {
  return source.typeSql === target.typeSql
    && source.unsigned === target.unsigned
    && normalize(source.charset) === normalize(target.charset)
    && JSON.stringify(source.enumMembers) === JSON.stringify(target.enumMembers);
}

function columnByName(table: Table, name: string): Column | undefined {
  return table.columns.find((column) => column.name === name);
}

function change(action: DataChange['action'], primaryKey: string[], row: Record<string, unknown>): DataChange {
  const key = Object.fromEntries(primaryKey.map((column) => [column, row[column]]));
  return {
    id: `${action}:${keyOf(primaryKey, row)}`,
    action,
    defaultChecked: action !== 'delete',
    primaryKey: key,
    values: row,
  };
}

function keyOf(primaryKey: string[], row: Record<string, unknown>): string {
  return JSON.stringify(primaryKey.map((column) => row[column] ?? null));
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left === null || left === undefined || right === null || right === undefined) {
    return (left === null || left === undefined) && (right === null || right === undefined);
  }
  if (typeof left === 'number' && typeof right === 'number') return Object.is(left, right);
  return left === right;
}

function batchInserts(table: string, columns: string[], rows: DataChange[], batchSize: number, maxPacketBytes: number): string[] {
  const statements: string[] = [];
  let batch: DataChange[] = [];
  const flush = () => {
    if (batch.length === 0) return;
    statements.push(insertSql(table, columns, batch));
    batch = [];
  };
  for (const row of rows) {
    if (batch.length > 0) {
      const combined = insertSql(table, columns, [...batch, row]);
      if (batch.length >= batchSize || Buffer.byteLength(combined) > maxPacketBytes) flush();
    }
    batch.push(row);
  }
  flush();
  return statements;
}

function insertSql(table: string, columns: string[], rows: DataChange[]): string {
  const columnList = columns.map(quoteIdent).join(', ');
  const values = rows.map((row) => `(${columns.map((column) => sqlLiteral(row.values[column])).join(', ')})`).join(', ');
  return `INSERT INTO ${quoteIdent(table)} (${columnList}) VALUES ${values}`;
}

function updateSql(table: string, primaryKey: string[], columns: string[], row: DataChange): string {
  const keys = new Set(primaryKey);
  const assignments = columns.filter((column) => !keys.has(column)).map((column) => `${quoteIdent(column)}=${sqlLiteral(row.values[column])}`);
  return `UPDATE ${quoteIdent(table)} SET ${assignments.join(', ')} WHERE ${whereSql(primaryKey, row)}`;
}

function deleteSql(table: string, primaryKey: string[], row: DataChange): string {
  return `DELETE FROM ${quoteIdent(table)} WHERE ${whereSql(primaryKey, row)}`;
}

function whereSql(primaryKey: string[], row: DataChange): string {
  return primaryKey.map((column) => `${quoteIdent(column)}=${sqlLiteral(row.primaryKey[column])}`).join(' AND ');
}

function normalize(value: string | null): string {
  return (value ?? '').toLowerCase();
}
