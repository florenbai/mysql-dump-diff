import { sqlString } from './quote.js';
import type { Column, ColumnFamily, DatabaseSchema, ForeignKey, Index, IndexColumn, MysqlVersion, Table } from './types.js';

export interface TableRow {
  tableName: string;
  engine: string | null;
  collation: string | null;
  comment: string | null;
  charset: string | null;
}

export interface ColumnRow {
  tableName: string;
  columnName: string;
  ordinal: number;
  columnType: string;
  dataType: string;
  charLength: number | null;
  numericPrecision: number | null;
  numericScale: number | null;
  nullable: boolean;
  columnDefault: string | null;
  extra: string;
  comment: string | null;
  charset: string | null;
  collation: string | null;
  generationExpression: string | null;
}

export interface IndexRow {
  tableName: string;
  indexName: string;
  nonUnique: boolean | number;
  indexType: string;
  seq: number;
  columnName: string | null;
  subPart: number | null;
  direction: 'ASC' | 'DESC' | 'A' | 'D' | null;
  expression: string | null;
}

export interface ForeignKeyRow {
  tableName: string;
  constraintName: string;
  columnName: string;
  ordinal: number;
  referencedSchema: string;
  referencedTable: string;
  referencedColumn: string;
  onUpdate: string;
  onDelete: string;
}

export interface CheckRow {
  tableName: string;
  name: string;
  expression: string;
}

export interface SchemaRows {
  tables: TableRow[];
  columns: ColumnRow[];
  indexes: IndexRow[];
  foreignKeys: ForeignKeyRow[];
  checks: CheckRow[];
}

const INTEGER_RANK: Record<string, number> = {
  tinyint: 1,
  smallint: 2,
  mediumint: 3,
  int: 4,
  integer: 4,
  bigint: 5,
};

export function parseServerVersion(version: string): { ok: true; version: MysqlVersion } | { ok: false; message: string } {
  if (/mariadb/i.test(version)) return { ok: false, message: '第一版不支持 MariaDB' };
  const match = /^(\d+)\.(\d+)/.exec(version.trim());
  if (!match) return { ok: false, message: `无法识别的 MySQL 版本：${version}` };
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (major === 5 && minor === 7) return { ok: true, version: '5.7' };
  if (major >= 8) return { ok: true, version: '8.0' };
  return { ok: false, message: `第一版只支持 MySQL 5.7 和 8.0，当前是 ${version}` };
}

export function isUserDatabase(name: string): boolean {
  return !['information_schema', 'performance_schema', 'mysql', 'sys'].includes(name.toLowerCase());
}

export function mapSchema(schema: string, rows: SchemaRows): DatabaseSchema {
  const columns = group(rows.columns, (row) => row.tableName);
  const indexes = group(rows.indexes, (row) => row.tableName);
  const foreignKeys = group(rows.foreignKeys, (row) => row.tableName);
  const checks = group(rows.checks, (row) => row.tableName);
  const tables = rows.tables.map((row) => mapTable(schema, row, columns.get(row.tableName) ?? [], indexes.get(row.tableName) ?? [], foreignKeys.get(row.tableName) ?? [], checks.get(row.tableName) ?? []));
  return { tables };
}

function mapTable(schema: string, row: TableRow, columns: ColumnRow[], indexes: IndexRow[], foreignKeys: ForeignKeyRow[], checks: CheckRow[]): Table {
  const mappedColumns = [...columns].sort((a, b) => a.ordinal - b.ordinal).map(mapColumn);
  const mappedIndexes = mapIndexes(indexes);
  return {
    name: row.tableName,
    engine: row.engine || 'InnoDB',
    charset: row.charset || charsetFromCollation(row.collation),
    collation: row.collation || '',
    comment: row.comment || '',
    columns: mappedColumns,
    indexes: mappedIndexes,
    foreignKeys: mapForeignKeys(schema, foreignKeys),
    primaryKey: mappedIndexes.find((index) => index.name === 'PRIMARY')?.columns.map((column) => column.name) ?? [],
    checks: checks.map((check) => ({ name: check.name, expression: check.expression })),
  };
}

function mapColumn(row: ColumnRow): Column {
  const parsed = parseColumnType(row.columnType, row.dataType);
  const extra = row.extra.toLowerCase();
  const generatedSql = row.generationExpression?.trim() || null;
  const timestampDefault = row.columnDefault ? normalizeCurrentTimestamp(row.columnDefault) : null;
  const expressionDefault = extra.includes('default_generated') && timestampDefault === null;
  return {
    name: row.columnName,
    ordinal: Number(row.ordinal),
    ...parsed,
    nullable: row.nullable,
    defaultSql: timestampDefault ?? defaultSql(row, parsed.family, expressionDefault),
    defaultIsExpression: expressionDefault,
    onUpdateCurrentTimestamp: extra.includes('on update current_timestamp'),
    autoIncrement: extra.includes('auto_increment'),
    generatedSql,
    generatedStored: Boolean(generatedSql) && extra.includes('stored'),
    charset: row.charset,
    collation: row.collation,
    comment: row.comment || '',
    invisible: extra.includes('invisible'),
  };
}

function parseColumnType(columnType: string, dataType: string): Pick<Column, 'typeSql' | 'family' | 'length' | 'precision' | 'scale' | 'unsigned' | 'enumMembers' | 'integerRank'> {
  const unsigned = /\bunsigned\b/i.test(columnType);
  const withoutUnsigned = columnType.replace(/\s+unsigned\b/i, '').trim();
  const data = dataType.toLowerCase();
  if (data in INTEGER_RANK || data === 'integer') {
    const normalized = data === 'integer' ? 'int' : data;
    return { typeSql: normalized, family: 'integer', length: null, precision: null, scale: null, unsigned, enumMembers: null, integerRank: INTEGER_RANK[normalized] };
  }
  if (data === 'enum' || data === 'set') {
    return {
      typeSql: withoutUnsigned,
      family: data,
      length: null,
      precision: null,
      scale: null,
      unsigned: false,
      enumMembers: parseQuotedList(withoutUnsigned.replace(/^(enum|set)\(/i, '').replace(/\)$/, '')),
      integerRank: null,
    };
  }
  const lengthMatch = /^(\w+)\((\d+)\)/.exec(withoutUnsigned);
  const decimalMatch = /^(\w+)\((\d+)\s*,\s*(\d+)\)/.exec(withoutUnsigned);
  const family = familyOf(data);
  return {
    typeSql: withoutUnsigned,
    family,
    length: family === 'string' || family === 'binary' ? numberOrNull(lengthMatch?.[2]) : null,
    precision: decimalMatch ? Number(decimalMatch[2]) : null,
    scale: decimalMatch ? Number(decimalMatch[3]) : null,
    unsigned,
    enumMembers: null,
    integerRank: null,
  };
}

function normalizeCurrentTimestamp(value: string): string | null {
  const match = /^current_timestamp(?:\((\d+)\))?$/i.exec(value.trim());
  if (!match) return null;
  return match[1] === undefined ? 'CURRENT_TIMESTAMP' : `CURRENT_TIMESTAMP(${match[1]})`;
}

function defaultSql(row: ColumnRow, family: ColumnFamily, expressionDefault: boolean): string | null {
  if (expressionDefault) return row.columnDefault;
  if (row.columnDefault === null) return null;
  if (/^current_timestamp(?:\(\d+\))?$/i.test(row.columnDefault)) return row.columnDefault.toUpperCase();
  if (family === 'integer' || family === 'decimal' || /^-?\d+(?:\.\d+)?$/.test(row.columnDefault)) return row.columnDefault;
  return sqlString(row.columnDefault);
}

function mapIndexes(rows: IndexRow[]): Index[] {
  const grouped = new Map<string, IndexRow[]>();
  for (const row of rows) {
    const list = grouped.get(row.indexName) ?? [];
    list.push(row);
    grouped.set(row.indexName, list);
  }
  return [...grouped.entries()].map(([name, parts]) => {
    const ordered = [...parts].sort((a, b) => a.seq - b.seq);
    const first = ordered[0];
    const columns: IndexColumn[] = ordered.flatMap((part) => {
      if (!part.columnName && !part.expression) return [];
      return [{
        name: part.columnName ?? '',
        prefixLength: part.subPart === null ? null : Number(part.subPart),
        direction: part.direction === 'D' || part.direction === 'DESC' ? 'DESC' : 'ASC',
        expression: part.expression,
      }];
    });
    return {
      name,
      unique: first.nonUnique === false || Number(first.nonUnique) === 0,
      type: first.indexType,
      columns,
    };
  });
}

function mapForeignKeys(schema: string, rows: ForeignKeyRow[]): ForeignKey[] {
  const grouped = new Map<string, ForeignKeyRow[]>();
  for (const row of rows) {
    const list = grouped.get(row.constraintName) ?? [];
    list.push(row);
    grouped.set(row.constraintName, list);
  }
  return [...grouped.values()].map((parts) => {
    const ordered = [...parts].sort((a, b) => a.ordinal - b.ordinal);
    const first = ordered[0];
    return {
      name: first.constraintName,
      columns: ordered.map((part) => part.columnName),
      referencedSchema: first.referencedSchema,
      referencedTable: first.referencedTable,
      referencedColumns: ordered.map((part) => part.referencedColumn),
      onUpdate: first.onUpdate,
      onDelete: first.onDelete,
      crossDatabase: first.referencedSchema !== schema,
    };
  });
}

function familyOf(dataType: string): ColumnFamily {
  if (['char', 'varchar', 'text', 'tinytext', 'mediumtext', 'longtext'].includes(dataType)) return 'string';
  if (['binary', 'varbinary', 'blob', 'tinyblob', 'mediumblob', 'longblob'].includes(dataType)) return 'binary';
  if (['decimal', 'numeric', 'fixed'].includes(dataType)) return 'decimal';
  if (['date', 'datetime', 'timestamp', 'time', 'year'].includes(dataType)) return 'temporal';
  return 'other';
}

function parseQuotedList(body: string): string[] {
  const values: string[] = [];
  let current = '';
  let quoted = false;
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (!quoted) {
      if (char === "'") quoted = true;
      continue;
    }
    if (char === "'" && body[index + 1] === "'") {
      current += "'";
      index += 1;
      continue;
    }
    if (char === "'") {
      quoted = false;
      values.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  return values;
}

function charsetFromCollation(collation: string | null): string {
  if (!collation) return '';
  const splitAt = collation.lastIndexOf('_');
  return splitAt === -1 ? collation : collation.slice(0, splitAt);
}

function numberOrNull(value: string | undefined): number | null {
  return value === undefined ? null : Number(value);
}

function group<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const name = key(row);
    const list = grouped.get(name) ?? [];
    list.push(row);
    grouped.set(name, list);
  }
  return grouped;
}
