export type ColumnFamily = 'string' | 'binary' | 'integer' | 'decimal' | 'enum' | 'set' | 'temporal' | 'other';

export interface Column {
  name: string;
  ordinal: number;
  typeSql: string;
  family: ColumnFamily;
  length: number | null;
  precision: number | null;
  scale: number | null;
  unsigned: boolean;
  nullable: boolean;
  defaultSql: string | null;
  defaultIsExpression: boolean;
  onUpdateCurrentTimestamp: boolean;
  autoIncrement: boolean;
  generatedSql: string | null;
  generatedStored: boolean;
  charset: string | null;
  collation: string | null;
  comment: string;
  invisible: boolean;
  enumMembers: string[] | null;
  integerRank: number | null;
}

export interface IndexColumn {
  name: string;
  prefixLength: number | null;
  direction: 'ASC' | 'DESC';
  expression: string | null;
}

export interface Index {
  name: string;
  unique: boolean;
  type: string;
  columns: IndexColumn[];
}

export interface ForeignKey {
  name: string;
  columns: string[];
  referencedSchema: string;
  referencedTable: string;
  referencedColumns: string[];
  onUpdate: string;
  onDelete: string;
  crossDatabase: boolean;
}

export interface CheckConstraint {
  name: string;
  expression: string;
}

export interface Table {
  name: string;
  engine: string;
  charset: string;
  collation: string;
  comment: string;
  columns: Column[];
  indexes: Index[];
  foreignKeys: ForeignKey[];
  primaryKey: string[];
  checks: CheckConstraint[];
}

export interface DatabaseSchema {
  tables: Table[];
}

export type MysqlVersion = '5.7' | '8.0';
export type ChangeStatus = 'ready' | 'error' | 'unsupported';

export interface SchemaChange {
  id: string;
  table: string;
  kind: 'table' | 'column' | 'index' | 'foreignKey' | 'check';
  action: 'create' | 'alter' | 'drop' | 'unsupported';
  summary: string;
  statements: string[];
  defaultChecked: boolean;
  checkable: boolean;
  status: ChangeStatus;
  message?: string;
  mayLockTable: boolean;
  phase: number;
  referencedTable?: string;
}
