import { mapSchema, type CheckRow, type ColumnRow, type ForeignKeyRow, type IndexRow, type SchemaRows, type TableRow } from '../engine/introspect.js';
import type { DatabaseSchema } from '../engine/types.js';

export type Query = (sql: string, params?: unknown[]) => Promise<object[]>;

const TABLES = `
  SELECT t.TABLE_NAME AS tableName, t.ENGINE AS engine, t.TABLE_COLLATION AS collation,
         t.TABLE_COMMENT AS comment, c.CHARACTER_SET_NAME AS charset
  FROM information_schema.TABLES t
  LEFT JOIN information_schema.COLLATIONS c ON c.COLLATION_NAME = t.TABLE_COLLATION
  WHERE t.TABLE_SCHEMA = ? AND t.TABLE_TYPE = 'BASE TABLE'
  ORDER BY t.TABLE_NAME
`;

const COLUMNS = `
  SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName, ORDINAL_POSITION AS ordinal,
         COLUMN_TYPE AS columnType, DATA_TYPE AS dataType,
         CHARACTER_MAXIMUM_LENGTH AS charLength, NUMERIC_PRECISION AS numericPrecision,
         NUMERIC_SCALE AS numericScale, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS columnDefault,
         EXTRA AS extra, COLUMN_COMMENT AS comment, CHARACTER_SET_NAME AS charset,
         COLLATION_NAME AS collation, GENERATION_EXPRESSION AS generationExpression
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = ?
  ORDER BY TABLE_NAME, ORDINAL_POSITION
`;

const INDEXES = `
  SELECT TABLE_NAME AS tableName, INDEX_NAME AS indexName, NON_UNIQUE AS nonUnique,
         INDEX_TYPE AS indexType, SEQ_IN_INDEX AS seq, COLUMN_NAME AS columnName,
         SUB_PART AS subPart, COLLATION AS direction, EXPRESSION AS expression
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = ?
  ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX
`;

const INDEXES_WITHOUT_EXPRESSION = `
  SELECT TABLE_NAME AS tableName, INDEX_NAME AS indexName, NON_UNIQUE AS nonUnique,
         INDEX_TYPE AS indexType, SEQ_IN_INDEX AS seq, COLUMN_NAME AS columnName,
         SUB_PART AS subPart, COLLATION AS direction, NULL AS expression
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = ?
  ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX
`;

const FOREIGN_KEYS = `
  SELECT k.TABLE_NAME AS tableName, k.CONSTRAINT_NAME AS constraintName, k.COLUMN_NAME AS columnName,
         k.ORDINAL_POSITION AS ordinal, k.REFERENCED_TABLE_SCHEMA AS referencedSchema,
         k.REFERENCED_TABLE_NAME AS referencedTable, k.REFERENCED_COLUMN_NAME AS referencedColumn,
         r.UPDATE_RULE AS onUpdate, r.DELETE_RULE AS onDelete
  FROM information_schema.KEY_COLUMN_USAGE k
  JOIN information_schema.REFERENTIAL_CONSTRAINTS r
    ON r.CONSTRAINT_SCHEMA = k.TABLE_SCHEMA AND r.TABLE_NAME = k.TABLE_NAME AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
  WHERE k.TABLE_SCHEMA = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL
  ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME, k.ORDINAL_POSITION
`;

const CHECKS = `
  SELECT tc.TABLE_NAME AS tableName, cc.CONSTRAINT_NAME AS name, cc.CHECK_CLAUSE AS expression
  FROM information_schema.CHECK_CONSTRAINTS cc
  JOIN information_schema.TABLE_CONSTRAINTS tc
    ON tc.CONSTRAINT_SCHEMA = cc.CONSTRAINT_SCHEMA AND tc.CONSTRAINT_NAME = cc.CONSTRAINT_NAME
  WHERE cc.CONSTRAINT_SCHEMA = ?
`;

export async function loadSchema(query: Query, schema: string): Promise<DatabaseSchema> {
  const tables = (await query(TABLES, [schema])).map(tableRow);
  const columns = (await query(COLUMNS, [schema])).map(columnRow);
  const indexes = await indexRows(query, schema);
  const foreignKeys = (await query(FOREIGN_KEYS, [schema])).map(foreignKeyRow);
  let checks: CheckRow[] = [];
  try {
    checks = (await query(CHECKS, [schema])).map(checkRow);
  } catch {
    checks = [];
  }
  const rows: SchemaRows = { tables, columns, indexes, foreignKeys, checks };
  return mapSchema(schema, rows);
}

async function indexRows(query: Query, schema: string): Promise<IndexRow[]> {
  try {
    return (await query(INDEXES, [schema])).map(indexRow);
  } catch {
    return (await query(INDEXES_WITHOUT_EXPRESSION, [schema])).map(indexRow);
  }
}

function tableRow(row: object): TableRow {
  return {
    tableName: text(field(row, 'tableName')),
    engine: optionalText(field(row, 'engine')),
    collation: optionalText(field(row, 'collation')),
    comment: optionalText(field(row, 'comment')),
    charset: optionalText(field(row, 'charset')),
  };
}

function columnRow(row: object): ColumnRow {
  const nullable = field(row, 'nullable');
  const columnDefault = field(row, 'columnDefault');
  const generationExpression = field(row, 'generationExpression');
  return {
    tableName: text(field(row, 'tableName')),
    columnName: text(field(row, 'columnName')),
    ordinal: Number(field(row, 'ordinal')),
    columnType: text(field(row, 'columnType')),
    dataType: text(field(row, 'dataType')),
    charLength: numberOrNull(field(row, 'charLength')),
    numericPrecision: numberOrNull(field(row, 'numericPrecision')),
    numericScale: numberOrNull(field(row, 'numericScale')),
    nullable: text(nullable).toUpperCase() === 'YES' || nullable === true,
    columnDefault: columnDefault === null || columnDefault === undefined ? null : text(columnDefault),
    extra: text(field(row, 'extra') ?? ''),
    comment: optionalText(field(row, 'comment')),
    charset: optionalText(field(row, 'charset')),
    collation: optionalText(field(row, 'collation')),
    generationExpression: generationExpression ? text(generationExpression) : null,
  };
}

function indexRow(row: object): IndexRow {
  const direction = optionalText(field(row, 'direction'));
  const nonUnique = field(row, 'nonUnique');
  return {
    tableName: text(field(row, 'tableName')),
    indexName: text(field(row, 'indexName')),
    nonUnique: typeof nonUnique === 'number' ? nonUnique : nonUnique === true,
    indexType: text(field(row, 'indexType')),
    seq: Number(field(row, 'seq')),
    columnName: optionalText(field(row, 'columnName')),
    subPart: numberOrNull(field(row, 'subPart')),
    direction: direction === 'A' || direction === 'D' || direction === 'ASC' || direction === 'DESC' ? direction : null,
    expression: optionalText(field(row, 'expression')),
  };
}

function foreignKeyRow(row: object): ForeignKeyRow {
  return {
    tableName: text(field(row, 'tableName')),
    constraintName: text(field(row, 'constraintName')),
    columnName: text(field(row, 'columnName')),
    ordinal: Number(field(row, 'ordinal')),
    referencedSchema: text(field(row, 'referencedSchema')),
    referencedTable: text(field(row, 'referencedTable')),
    referencedColumn: text(field(row, 'referencedColumn')),
    onUpdate: text(field(row, 'onUpdate')),
    onDelete: text(field(row, 'onDelete')),
  };
}

function checkRow(row: object): CheckRow {
  return {
    tableName: text(field(row, 'tableName')),
    name: text(field(row, 'name')),
    expression: text(field(row, 'expression')),
  };
}

function field(row: object, key: string): unknown {
  return (row as Record<string, unknown>)[key];
}

function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

function optionalText(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  return String(value);
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
