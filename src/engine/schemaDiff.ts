import { quoteIdent, sqlString } from './quote.js';
import type { Column, DatabaseSchema, ForeignKey, Index, MysqlVersion, SchemaChange, Table } from './types.ts';

const Phase = {
  dropForeignKey: 10,
  dropIndex: 15,
  dropTable: 20,
  createTable: 30,
  addColumn: 40,
  alterColumn: 50,
  dropColumn: 60,
  addIndex: 80,
  tableOption: 90,
  addForeignKey: 100,
} as const;

export function diffSchema(source: DatabaseSchema, target: DatabaseSchema, options: { targetVersion: MysqlVersion }): SchemaChange[] {
  const changes: SchemaChange[] = [];
  const sourceTables = byName(source.tables);
  const targetTables = byName(target.tables);
  const names = [...new Set([...sourceTables.keys(), ...targetTables.keys()])].sort();

  for (const name of names) {
    const left = sourceTables.get(name);
    const right = targetTables.get(name);
    if (left && !right) changes.push(...createTableChanges(left, options.targetVersion));
    else if (!left && right) changes.push(...dropTableChanges(right));
    else if (left && right) changes.push(...alterTableChanges(left, right, options.targetVersion));
  }
  return changes;
}

export function needsTypedConfirmation(
  changes: readonly { id: string; defaultChecked: boolean; checkable: boolean; status: string }[],
  selected: ReadonlySet<string>,
): boolean {
  return changes.some((change) => selected.has(change.id) && change.checkable && change.status === 'ready' && !change.defaultChecked);
}

export function planSchemaSql(
  changes: SchemaChange[],
  selected: ReadonlySet<string>,
  options?: { existingTargetTables?: string[] },
): string[] {
  const chosen = changes.filter((change) => selected.has(change.id) && change.checkable && change.status === 'ready' && change.statements.length > 0);
  const droppedTables = new Set(chosen.filter((change) => change.kind === 'table' && change.action === 'drop').map((change) => change.table));
  const withoutDroppedChildren = chosen.filter((change) => !(droppedTables.has(change.table) && !(change.kind === 'table' && change.action === 'drop')));
  const createdTables = new Set(withoutDroppedChildren.filter((change) => change.kind === 'table' && change.action === 'create').map((change) => change.table));
  const existing = new Set(options?.existingTargetTables ?? []);
  const executable = withoutDroppedChildren.filter((change) => {
    if (change.kind !== 'foreignKey' || change.action === 'drop') return true;
    return change.referencedTable !== undefined && (existing.has(change.referencedTable) || createdTables.has(change.referencedTable));
  });
  const createOrder = tableCreationOrder(executable);
  const ordered = [...executable].sort((a, b) => {
    if (a.phase !== b.phase) return a.phase - b.phase;
    if (a.phase === Phase.createTable) return (createOrder.get(a.table) ?? 0) - (createOrder.get(b.table) ?? 0);
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return ordered.flatMap((change) => change.statements);
}

function createTableChanges(table: Table, version: MysqlVersion): SchemaChange[] {
  const changes: SchemaChange[] = [ready({
    id: `${table.name}.table.create`,
    table: table.name,
    kind: 'table',
    action: 'create',
    summary: `新建表 ${table.name}`,
    statements: [createTableSql(table, version)],
    defaultChecked: true,
    mayLockTable: false,
    phase: Phase.createTable,
  })];
  changes.push(...foreignKeyChanges(table, new Map()));
  changes.push(...checkChanges(table, []));
  return changes;
}

function dropTableChanges(table: Table): SchemaChange[] {
  const changes: SchemaChange[] = [];
  for (const foreignKey of table.foreignKeys) {
    if (foreignKey.crossDatabase) continue;
    changes.push(ready({
      id: `${table.name}.foreignKey.drop.${foreignKey.name}`,
      table: table.name,
      kind: 'foreignKey',
      action: 'drop',
      summary: `删除外键 ${table.name}.${foreignKey.name}`,
      statements: [`ALTER TABLE ${quoteIdent(table.name)} DROP FOREIGN KEY ${quoteIdent(foreignKey.name)}`],
      defaultChecked: false,
      mayLockTable: true,
      phase: Phase.dropForeignKey,
      referencedTable: foreignKey.referencedTable,
    }));
  }
  for (const index of table.indexes) {
    if (index.name === 'PRIMARY') continue;
    changes.push(ready({
      id: `${table.name}.index.drop.${index.name}`,
      table: table.name,
      kind: 'index',
      action: 'drop',
      summary: `删除索引 ${table.name}.${index.name}`,
      statements: [`ALTER TABLE ${quoteIdent(table.name)} DROP INDEX ${quoteIdent(index.name)}`],
      defaultChecked: false,
      mayLockTable: true,
      phase: Phase.dropIndex,
    }));
  }
  for (const column of table.columns) {
    changes.push(ready({
      id: `${table.name}.column.drop.${column.name}`,
      table: table.name,
      kind: 'column',
      action: 'drop',
      summary: `删除列 ${table.name}.${column.name}`,
      statements: [`ALTER TABLE ${quoteIdent(table.name)} DROP COLUMN ${quoteIdent(column.name)}`],
      defaultChecked: false,
      mayLockTable: true,
      phase: Phase.dropColumn,
    }));
  }
  changes.push(ready({
    id: `${table.name}.table.drop`,
    table: table.name,
    kind: 'table',
    action: 'drop',
    summary: `删除表 ${table.name}`,
    statements: [`DROP TABLE ${quoteIdent(table.name)}`],
    defaultChecked: false,
    mayLockTable: true,
    phase: Phase.dropTable,
  }));
  return changes;
}

function alterTableChanges(source: Table, target: Table, version: MysqlVersion): SchemaChange[] {
  const changes: SchemaChange[] = [];
  if (source.engine !== target.engine) {
    changes.push(ready({
      id: `${source.name}.table.engine`,
      table: source.name,
      kind: 'table',
      action: 'alter',
      summary: `修改表 ${source.name} 的引擎`,
      statements: [`ALTER TABLE ${quoteIdent(source.name)} ENGINE=${source.engine}`],
      defaultChecked: false,
      mayLockTable: true,
      phase: Phase.tableOption,
    }));
  }
  if (source.charset !== target.charset) {
    changes.push(ready({
      id: `${source.name}.table.charset`,
      table: source.name,
      kind: 'table',
      action: 'alter',
      summary: `修改表 ${source.name} 的默认字符集`,
      statements: [`ALTER TABLE ${quoteIdent(source.name)} DEFAULT CHARACTER SET ${source.charset}`],
      defaultChecked: false,
      mayLockTable: true,
      phase: Phase.tableOption,
    }));
  }
  if (source.collation !== target.collation) {
    changes.push(ready({
      id: `${source.name}.table.collation`,
      table: source.name,
      kind: 'table',
      action: 'alter',
      summary: `修改表 ${source.name} 的默认排序规则`,
      statements: [`ALTER TABLE ${quoteIdent(source.name)} DEFAULT COLLATE ${source.collation}`],
      defaultChecked: false,
      mayLockTable: true,
      phase: Phase.tableOption,
    }));
  }
  if (source.comment !== target.comment) {
    changes.push(ready({
      id: `${source.name}.table.comment`,
      table: source.name,
      kind: 'table',
      action: 'alter',
      summary: `修改表 ${source.name} 的注释`,
      statements: [`ALTER TABLE ${quoteIdent(source.name)} COMMENT=${sqlString(source.comment)}`],
      defaultChecked: true,
      mayLockTable: false,
      phase: Phase.tableOption,
    }));
  }

  const sourceColumns = byName(source.columns);
  const targetColumns = byName(target.columns);
  for (const name of [...new Set([...sourceColumns.keys(), ...targetColumns.keys()])].sort()) {
    const left = sourceColumns.get(name);
    const right = targetColumns.get(name);
    if (left && !right) changes.push(columnChange(source, left, null, version));
    else if (!left && right) changes.push(dropColumn(source.name, right));
    else if (left && right && columnChanged(left, right)) changes.push(columnChange(source, left, right, version));
  }

  const sourceIndexes = byName(source.indexes.filter((item) => item.name !== 'PRIMARY'));
  const targetIndexes = byName(target.indexes.filter((item) => item.name !== 'PRIMARY'));
  for (const name of [...new Set([...sourceIndexes.keys(), ...targetIndexes.keys()])].sort()) {
    const left = sourceIndexes.get(name);
    const right = targetIndexes.get(name);
    if (left && !right) changes.push(indexChange(source.name, left, 'create', version));
    else if (!left && right) changes.push(indexChange(source.name, right, 'drop', version));
    else if (left && right && indexKey(left) !== indexKey(right)) changes.push(indexChange(source.name, left, 'alter', version, right));
  }

  changes.push(...foreignKeyChanges(source, byName(target.foreignKeys)));
  changes.push(...checkChanges(source, target.checks));
  return changes;
}

function columnChange(table: Table, source: Column, target: Column | null, version: MysqlVersion): SchemaChange {
  const creating = target === null;
  const blocked = versionBlock(source, version);
  const safe = creating ? createColumnIsSafe(source) : columnAlterIsSafe(source, target);
  const id = `${table.name}.column.${creating ? 'create' : 'alter'}.${source.name}`;
  if (blocked) {
    return blockedChange({
      id,
      table: table.name,
      kind: 'column',
      action: creating ? 'create' : 'alter',
      summary: `${creating ? '新建' : '修改'}列 ${table.name}.${source.name}`,
      message: blocked,
      phase: creating ? Phase.addColumn : Phase.alterColumn,
    });
  }
  const position = positionClause(table, source);
  const definition = columnDefinition(source, version);
  const statement = creating
    ? `ALTER TABLE ${quoteIdent(table.name)} ADD COLUMN ${definition}${position}`
    : `ALTER TABLE ${quoteIdent(table.name)} MODIFY COLUMN ${definition}${position}`;
  return ready({
    id,
    table: table.name,
    kind: 'column',
    action: creating ? 'create' : 'alter',
    summary: `${creating ? '新建' : '修改'}列 ${table.name}.${source.name}`,
    statements: [statement],
    defaultChecked: safe,
    mayLockTable: true,
    phase: creating ? Phase.addColumn : Phase.alterColumn,
  });
}

function dropColumn(table: string, column: Column): SchemaChange {
  return ready({
    id: `${table}.column.drop.${column.name}`,
    table,
    kind: 'column',
    action: 'drop',
    summary: `删除列 ${table}.${column.name}`,
    statements: [`ALTER TABLE ${quoteIdent(table)} DROP COLUMN ${quoteIdent(column.name)}`],
    defaultChecked: false,
    mayLockTable: true,
    phase: Phase.dropColumn,
  });
}

function indexChange(table: string, index: Index, action: 'create' | 'drop' | 'alter', version: MysqlVersion, previous?: Index): SchemaChange {
  if (version === '5.7' && index.columns.some((column) => column.expression)) {
    return blockedChange({
      id: `${table}.index.${action}.${index.name}`,
      table,
      kind: 'index',
      action,
      summary: `索引 ${table}.${index.name}`,
      message: '目标是 MySQL 5.7，不能使用函数索引',
      phase: Phase.addIndex,
    });
  }
  const statements = action === 'drop'
    ? [`ALTER TABLE ${quoteIdent(table)} DROP INDEX ${quoteIdent(index.name)}`]
    : action === 'alter' && previous
      ? [
          `ALTER TABLE ${quoteIdent(table)} DROP INDEX ${quoteIdent(previous.name)}`,
          `ALTER TABLE ${quoteIdent(table)} ADD ${indexSpec(index)}`,
        ]
      : [`ALTER TABLE ${quoteIdent(table)} ADD ${indexSpec(index)}`];
  return ready({
    id: `${table}.index.${action}.${index.name}`,
    table,
    kind: 'index',
    action,
    summary: `${action === 'create' ? '新建' : action === 'drop' ? '删除' : '修改'}索引 ${table}.${index.name}`,
    statements,
    defaultChecked: action === 'create',
    mayLockTable: true,
    phase: action === 'drop' ? Phase.dropIndex : Phase.addIndex,
  });
}

function foreignKeyChanges(source: Table, targetKeys: Map<string, ForeignKey>): SchemaChange[] {
  const changes: SchemaChange[] = [];
  const seen = new Set<string>();
  for (const foreignKey of source.foreignKeys) {
    seen.add(foreignKey.name);
    const current = targetKeys.get(foreignKey.name);
    if (foreignKey.crossDatabase) {
      changes.push(unsupported({
        id: `${source.name}.foreignKey.unsupported.${foreignKey.name}`,
        table: source.name,
        kind: 'foreignKey',
        summary: `外键 ${source.name}.${foreignKey.name} 引用了其他库`,
        message: '引用本库以外的外键只展示，不生成 SQL',
        phase: Phase.addForeignKey,
        referencedTable: foreignKey.referencedTable,
      }));
      continue;
    }
    if (current && foreignKeyKey(current) === foreignKeyKey(foreignKey)) continue;
    const action = current ? 'alter' : 'create';
    const statements = [
      ...(current ? [`ALTER TABLE ${quoteIdent(source.name)} DROP FOREIGN KEY ${quoteIdent(current.name)}`] : []),
      `ALTER TABLE ${quoteIdent(source.name)} ADD CONSTRAINT ${quoteIdent(foreignKey.name)} ${foreignKeySpec(foreignKey)}`,
    ];
    changes.push(ready({
      id: `${source.name}.foreignKey.${action}.${foreignKey.name}`,
      table: source.name,
      kind: 'foreignKey',
      action,
      summary: `${current ? '修改' : '新建'}外键 ${source.name}.${foreignKey.name}`,
      statements,
      defaultChecked: false,
      mayLockTable: true,
      phase: Phase.addForeignKey,
      referencedTable: foreignKey.referencedTable,
    }));
  }
  for (const foreignKey of targetKeys.values()) {
    if (seen.has(foreignKey.name) || foreignKey.crossDatabase) continue;
    changes.push(ready({
      id: `${source.name}.foreignKey.drop.${foreignKey.name}`,
      table: source.name,
      kind: 'foreignKey',
      action: 'drop',
      summary: `删除外键 ${source.name}.${foreignKey.name}`,
      statements: [`ALTER TABLE ${quoteIdent(source.name)} DROP FOREIGN KEY ${quoteIdent(foreignKey.name)}`],
      defaultChecked: false,
      mayLockTable: true,
      phase: Phase.dropForeignKey,
      referencedTable: foreignKey.referencedTable,
    }));
  }
  return changes;
}

function checkChanges(source: Table, targetChecks: { name: string; expression: string }[]): SchemaChange[] {
  const target = byName(targetChecks);
  const changes: SchemaChange[] = [];
  for (const check of source.checks) {
    const current = target.get(check.name);
    if (current && current.expression === check.expression) continue;
    changes.push(unsupported({
      id: `${source.name}.check.unsupported.${check.name}`,
      table: source.name,
      kind: 'check',
      summary: `CHECK 约束 ${source.name}.${check.name}`,
      message: 'CHECK 约束在第一版只展示，不生成 SQL',
      phase: Phase.addForeignKey,
    }));
  }
  return changes;
}

function createTableSql(table: Table, version: MysqlVersion): string {
  const columns = [...table.columns].sort((a, b) => a.ordinal - b.ordinal).map((column) => columnDefinition(column, version));
  const primary = table.primaryKey.length > 0 ? [`PRIMARY KEY (${table.primaryKey.map(quoteIdent).join(', ')})`] : [];
  const indexes = table.indexes.filter((index) => index.name !== 'PRIMARY').map((index) => indexSpec(index));
  const body = [...columns, ...primary, ...indexes].join(',\n  ');
  const comment = table.comment ? ` COMMENT=${sqlString(table.comment)}` : '';
  return `CREATE TABLE ${quoteIdent(table.name)} (\n  ${body}\n) ENGINE=${table.engine} DEFAULT CHARSET=${table.charset} COLLATE=${table.collation}${comment}`;
}

function columnDefinition(column: Column, version: MysqlVersion): string {
  const parts = [quoteIdent(column.name), column.typeSql];
  if (column.unsigned) parts.push('unsigned');
  if (column.charset) parts.push(`CHARACTER SET ${column.charset}`);
  if (column.collation) parts.push(`COLLATE ${column.collation}`);
  if (column.generatedSql) {
    parts.push(`GENERATED ALWAYS AS (${column.generatedSql}) ${column.generatedStored ? 'STORED' : 'VIRTUAL'}`);
  } else {
    parts.push(column.nullable ? 'NULL' : 'NOT NULL');
    const defaultSql = timestampDefaultForColumn(column.typeSql, column.defaultSql);
    if (defaultSql !== null) {
      const expression = column.defaultIsExpression && !isCurrentTimestamp(defaultSql);
      parts.push(expression ? `DEFAULT (${defaultSql})` : `DEFAULT ${defaultSql}`);
    }
    if (column.onUpdateCurrentTimestamp) parts.push(`ON UPDATE ${currentTimestampFor(column.typeSql)}`);
    if (column.autoIncrement) parts.push('AUTO_INCREMENT');
  }
  if (column.comment) parts.push(`COMMENT ${sqlString(column.comment)}`);
  if (version === '8.0' && column.invisible) parts.push('INVISIBLE');
  return parts.join(' ');
}

function timestampDefaultForColumn(typeSql: string, defaultSql: string | null): string | null {
  if (defaultSql === null || !isCurrentTimestamp(defaultSql)) return defaultSql;
  return currentTimestampFor(typeSql);
}

function currentTimestampFor(typeSql: string): string {
  const precision = /(?:datetime|timestamp)\((\d+)\)/i.exec(typeSql);
  if (!precision || precision[1] === '0') return 'CURRENT_TIMESTAMP';
  return `CURRENT_TIMESTAMP(${precision[1]})`;
}

function isCurrentTimestamp(value: string): boolean {
  return /^current_timestamp(?:\(\d+\))?$/i.test(value.trim());
}

function positionClause(table: Table, column: Column): string {
  const ordered = [...table.columns].sort((a, b) => a.ordinal - b.ordinal);
  const index = ordered.findIndex((item) => item.name === column.name);
  if (index <= 0) return ' FIRST';
  return ` AFTER ${quoteIdent(ordered[index - 1].name)}`;
}

function indexSpec(index: Index): string {
  const kind = index.name === 'PRIMARY'
    ? 'PRIMARY KEY'
    : `${index.unique ? 'UNIQUE ' : ''}${index.type === 'FULLTEXT' ? 'FULLTEXT ' : index.type === 'SPATIAL' ? 'SPATIAL ' : ''}INDEX ${quoteIdent(index.name)}`;
  const columns = index.columns.map((column) => {
    if (column.expression) return `(${column.expression})`;
    const prefix = column.prefixLength === null ? '' : `(${column.prefixLength})`;
    const direction = column.direction === 'DESC' ? ' DESC' : '';
    return `${quoteIdent(column.name)}${prefix}${direction}`;
  }).join(', ');
  return `${kind} (${columns})`;
}

function foreignKeySpec(foreignKey: ForeignKey): string {
  return `FOREIGN KEY (${foreignKey.columns.map(quoteIdent).join(', ')}) REFERENCES ${quoteIdent(foreignKey.referencedTable)} (${foreignKey.referencedColumns.map(quoteIdent).join(', ')}) ON UPDATE ${foreignKey.onUpdate} ON DELETE ${foreignKey.onDelete}`;
}

function versionBlock(column: Column, version: MysqlVersion): string | null {
  if (version !== '5.7') return null;
  if (column.defaultIsExpression) return '目标是 MySQL 5.7，不能使用表达式默认值';
  if (column.invisible) return '目标是 MySQL 5.7，不能使用 INVISIBLE 列';
  return null;
}

function createColumnIsSafe(column: Column): boolean {
  return !column.defaultIsExpression;
}

function columnAlterIsSafe(source: Column, target: Column): boolean {
  if (!typeChangeIsSafe(source, target)) return false;
  if (normalize(source.charset) !== normalize(target.charset)) return false;
  if (normalize(source.collation) !== normalize(target.collation)) return false;
  if (!source.nullable && target.nullable) return false;
  if (source.generatedSql !== target.generatedSql || source.generatedStored !== target.generatedStored) return false;
  return true;
}

function typeChangeIsSafe(source: Column, target: Column): boolean {
  if (source.family !== target.family) return false;
  if (source.unsigned !== target.unsigned) return false;
  if (source.family === 'integer') return (source.integerRank ?? 0) >= (target.integerRank ?? 0);
  if (source.family === 'string' || source.family === 'binary') {
    return baseType(source.typeSql) === baseType(target.typeSql) && (source.length ?? 0) >= (target.length ?? 0);
  }
  if (source.family === 'decimal') {
    return (source.precision ?? 0) >= (target.precision ?? 0) && (source.scale ?? 0) >= (target.scale ?? 0);
  }
  if (source.family === 'enum' || source.family === 'set') {
    const change = memberChange(source.enumMembers ?? [], target.enumMembers ?? []);
    return change === 'same' || change === 'append';
  }
  return source.typeSql === target.typeSql;
}

function columnChanged(source: Column, target: Column): boolean {
  return source.ordinal !== target.ordinal
    || source.typeSql !== target.typeSql
    || source.unsigned !== target.unsigned
    || source.nullable !== target.nullable
    || source.defaultSql !== target.defaultSql
    || source.defaultIsExpression !== target.defaultIsExpression
    || source.onUpdateCurrentTimestamp !== target.onUpdateCurrentTimestamp
    || source.autoIncrement !== target.autoIncrement
    || source.generatedSql !== target.generatedSql
    || source.generatedStored !== target.generatedStored
    || normalize(source.charset) !== normalize(target.charset)
    || normalize(source.collation) !== normalize(target.collation)
    || source.comment !== target.comment
    || source.invisible !== target.invisible
    || memberChange(source.enumMembers ?? [], target.enumMembers ?? []) !== 'same';
}

function memberChange(source: string[], target: string[]): 'same' | 'append' | 'dangerous' {
  if (source.length === target.length && source.every((value, index) => value === target[index])) return 'same';
  if (source.length > target.length && target.every((value, index) => value === source[index])) return 'append';
  return 'dangerous';
}

function tableCreationOrder(changes: SchemaChange[]): Map<string, number> {
  const created = changes.filter((change) => change.kind === 'table' && change.action === 'create').map((change) => change.table);
  const createdSet = new Set(created);
  const dependencies = new Map<string, Set<string>>(created.map((name) => [name, new Set()]));
  for (const change of changes) {
    if (change.kind !== 'foreignKey' || !createdSet.has(change.table) || !change.referencedTable || !createdSet.has(change.referencedTable)) continue;
    dependencies.get(change.table)?.add(change.referencedTable);
  }
  const order = new Map<string, number>();
  const pending = [...created];
  let position = 0;
  while (pending.length > 0) {
    const readyNames = pending.filter((name) => [...(dependencies.get(name) ?? [])].every((parent) => order.has(parent))).sort();
    const next = readyNames.length > 0 ? readyNames : [...pending].sort();
    for (const name of next) {
      order.set(name, position++);
      const index = pending.indexOf(name);
      pending.splice(index, 1);
    }
    if (readyNames.length === 0 && next.length > 0) {
      dependencies.get(next[0])?.clear();
    }
  }
  return order;
}

function ready(change: Omit<SchemaChange, 'checkable' | 'status'> & { status?: SchemaChange['status'] }): SchemaChange {
  return { ...change, checkable: true, status: 'ready' };
}

function blockedChange(change: Pick<SchemaChange, 'id' | 'table' | 'kind' | 'action' | 'summary' | 'message' | 'phase'>): SchemaChange {
  return {
    ...change,
    statements: [],
    defaultChecked: false,
    checkable: false,
    status: 'error',
    mayLockTable: false,
  };
}

function unsupported(change: Pick<SchemaChange, 'id' | 'table' | 'kind' | 'summary' | 'message' | 'phase' | 'referencedTable'>): SchemaChange {
  return {
    ...change,
    action: 'unsupported',
    statements: [],
    defaultChecked: false,
    checkable: false,
    status: 'unsupported',
    mayLockTable: false,
  };
}

function baseType(typeSql: string): string {
  return typeSql.replace(/\(.*\)/s, '').trim().toLowerCase();
}

function normalize(value: string | null): string {
  return (value ?? '').toLowerCase();
}

function indexKey(index: Index): string {
  return JSON.stringify([index.unique, index.type, index.columns]);
}

function foreignKeyKey(foreignKey: ForeignKey): string {
  return JSON.stringify([
    foreignKey.columns,
    foreignKey.referencedSchema,
    foreignKey.referencedTable,
    foreignKey.referencedColumns,
    foreignKey.onUpdate,
    foreignKey.onDelete,
  ]);
}

function byName<T extends { name: string }>(items: readonly T[]): Map<string, T> {
  return new Map(items.map((item) => [item.name, item]));
}
