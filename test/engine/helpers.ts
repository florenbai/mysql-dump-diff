import type { Column, Index, Table } from '../../src/engine/types.ts';

export function column(overrides: Partial<Column> & Pick<Column, 'name'>): Column {
  return {
    ordinal: 1,
    typeSql: 'int',
    family: 'integer',
    length: null,
    precision: null,
    scale: null,
    unsigned: false,
    nullable: false,
    defaultSql: null,
    defaultIsExpression: false,
    onUpdateCurrentTimestamp: false,
    autoIncrement: false,
    generatedSql: null,
    generatedStored: false,
    charset: null,
    collation: null,
    comment: '',
    invisible: false,
    enumMembers: null,
    integerRank: 4,
    ...overrides,
  };
}

export function index(overrides: Partial<Index> & Pick<Index, 'name'>): Index {
  return {
    unique: false,
    type: 'BTREE',
    columns: [],
    ...overrides,
  };
}

export function table(overrides: Partial<Table> & Pick<Table, 'name'>): Table {
  return {
    engine: 'InnoDB',
    charset: 'utf8mb4',
    collation: 'utf8mb4_0900_ai_ci',
    comment: '',
    columns: [],
    indexes: [],
    foreignKeys: [],
    primaryKey: [],
    checks: [],
    ...overrides,
  };
}
