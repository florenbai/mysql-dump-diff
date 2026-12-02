import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diffSchema, planSchemaSql } from '../../src/engine/schemaDiff.ts';
import type { SchemaChange } from '../../src/engine/types.ts';
import { column, index, table } from './helpers.ts';

function change(changes: SchemaChange[], id: string): SchemaChange {
  const found = changes.find((item) => item.id === id);
  assert.ok(found, `missing change ${id}`);
  return found;
}

describe('diffSchema', () => {
  it('creates a missing table without foreign keys and checks it by default', () => {
    const source = table({
      name: 'child',
      columns: [column({ name: 'id', autoIncrement: true, ordinal: 1 })],
      indexes: [index({ name: 'PRIMARY', unique: true, columns: [{ name: 'id', prefixLength: null, direction: 'ASC', expression: null }] })],
      primaryKey: ['id'],
      foreignKeys: [{
        name: 'fk_parent',
        columns: ['id'],
        referencedSchema: 'app',
        referencedTable: 'parent',
        referencedColumns: ['id'],
        onUpdate: 'RESTRICT',
        onDelete: 'CASCADE',
        crossDatabase: false,
      }],
    });

    const changes = diffSchema({ tables: [source] }, { tables: [] }, { targetVersion: '8.0' });
    const created = change(changes, 'child.table.create');
    assert.equal(created.defaultChecked, true);
    assert.equal(created.checkable, true);
    assert.match(created.statements[0], /^CREATE TABLE `child`/);
    assert.doesNotMatch(created.statements[0], /FOREIGN KEY|REFERENCES/i);
    const fk = change(changes, 'child.foreignKey.create.fk_parent');
    assert.equal(fk.defaultChecked, false);
    assert.match(fk.statements[0], /ADD CONSTRAINT `fk_parent` FOREIGN KEY/);
  });

  it('leaves a dropped table unchecked', () => {
    const target = table({ name: 'gone', columns: [column({ name: 'id' })], primaryKey: ['id'] });
    const dropped = change(diffSchema({ tables: [] }, { tables: [target] }, { targetVersion: '8.0' }), 'gone.table.drop');
    assert.equal(dropped.defaultChecked, false);
    assert.equal(dropped.statements[0], 'DROP TABLE `gone`');
  });

  it('checks a new column and leaves a dropped column unchecked', () => {
    const base = table({
      name: 't',
      columns: [column({ name: 'id', ordinal: 1 })],
      primaryKey: ['id'],
    });
    const withName = table({
      ...base,
      columns: [
        column({ name: 'id', ordinal: 1 }),
        column({ name: 'name', ordinal: 2, typeSql: 'varchar(20)', family: 'string', length: 20, charset: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci', nullable: true, integerRank: null }),
      ],
    });
    const added = change(diffSchema({ tables: [withName] }, { tables: [base] }, { targetVersion: '8.0' }), 't.column.create.name');
    assert.equal(added.defaultChecked, true);
    assert.match(added.statements[0], /ADD COLUMN `name` varchar\(20\).* AFTER `id`/);

    const removed = change(diffSchema({ tables: [base] }, { tables: [withName] }, { targetVersion: '8.0' }), 't.column.drop.name');
    assert.equal(removed.defaultChecked, false);
    assert.equal(removed.statements[0], 'ALTER TABLE `t` DROP COLUMN `name`');
  });

  it('checks safe widenings and leaves lossy type changes unchecked', () => {
    const id = column({ name: 'id', ordinal: 1 });
    const cases: Array<{ name: string; source: ReturnType<typeof column>; target: ReturnType<typeof column>; checked: boolean }> = [
      {
        name: 't.column.alter.title',
        source: column({ name: 'title', ordinal: 2, typeSql: 'varchar(40)', family: 'string', length: 40, charset: 'utf8mb4', integerRank: null }),
        target: column({ name: 'title', ordinal: 2, typeSql: 'varchar(20)', family: 'string', length: 20, charset: 'utf8mb4', integerRank: null }),
        checked: true,
      },
      {
        name: 't.column.alter.title',
        source: column({ name: 'title', ordinal: 2, typeSql: 'varchar(10)', family: 'string', length: 10, charset: 'utf8mb4', integerRank: null }),
        target: column({ name: 'title', ordinal: 2, typeSql: 'varchar(20)', family: 'string', length: 20, charset: 'utf8mb4', integerRank: null }),
        checked: false,
      },
      {
        name: 't.column.alter.n',
        source: column({ name: 'n', ordinal: 2, typeSql: 'bigint', integerRank: 5 }),
        target: column({ name: 'n', ordinal: 2, typeSql: 'int', integerRank: 4 }),
        checked: true,
      },
      {
        name: 't.column.alter.n',
        source: column({ name: 'n', ordinal: 2, typeSql: 'int', unsigned: true }),
        target: column({ name: 'n', ordinal: 2, typeSql: 'int', unsigned: false }),
        checked: false,
      },
      {
        name: 't.column.alter.n',
        source: column({ name: 'n', ordinal: 2, typeSql: 'varchar(20)', family: 'string', length: 20, charset: 'utf8mb4', integerRank: null }),
        target: column({ name: 'n', ordinal: 2, typeSql: 'int' }),
        checked: false,
      },
    ];

    for (const item of cases) {
      const source = table({ name: 't', columns: [id, item.source], primaryKey: ['id'] });
      const target = table({ name: 't', columns: [id, item.target], primaryKey: ['id'] });
      const found = change(diffSchema({ tables: [source] }, { tables: [target] }, { targetVersion: '8.0' }), item.name);
      assert.equal(found.defaultChecked, item.checked, item.source.typeSql);
    }
  });

  it('checks a comment-only change and leaves an engine change unchecked', () => {
    const cols = [column({ name: 'id', ordinal: 1 })];
    const source = table({ name: 't', columns: cols, primaryKey: ['id'], comment: '新', engine: 'MyISAM' });
    const target = table({ name: 't', columns: cols, primaryKey: ['id'], comment: '旧', engine: 'InnoDB' });
    const changes = diffSchema({ tables: [source] }, { tables: [target] }, { targetVersion: '8.0' });
    assert.equal(change(changes, 't.table.comment').defaultChecked, true);
    assert.equal(change(changes, 't.table.engine').defaultChecked, false);
  });

  it('leaves a column unchecked when a safe comment rides along with a type-family change', () => {
    const sourceCol = column({
      name: 'n',
      ordinal: 2,
      typeSql: 'varchar(20)',
      family: 'string',
      length: 20,
      charset: 'utf8mb4',
      integerRank: null,
      comment: '名字',
    });
    const targetCol = column({ name: 'n', ordinal: 2, typeSql: 'int', comment: '' });
    const source = table({ name: 't', columns: [column({ name: 'id' }), sourceCol], primaryKey: ['id'] });
    const target = table({ name: 't', columns: [column({ name: 'id' }), targetCol], primaryKey: ['id'] });
    const found = change(diffSchema({ tables: [source] }, { tables: [target] }, { targetVersion: '8.0' }), 't.column.alter.n');
    assert.equal(found.defaultChecked, false);
    assert.equal(found.statements.length, 1);
  });

  it('checks an enum member appended at the end and leaves a reorder unchecked', () => {
    const id = column({ name: 'id' });
    const appended = diffSchema({
      tables: [table({ name: 't', primaryKey: ['id'], columns: [id, column({ name: 's', ordinal: 2, typeSql: "enum('a','b','c')", family: 'enum', enumMembers: ['a', 'b', 'c'], integerRank: null })] })],
    }, {
      tables: [table({ name: 't', primaryKey: ['id'], columns: [id, column({ name: 's', ordinal: 2, typeSql: "enum('a','b')", family: 'enum', enumMembers: ['a', 'b'], integerRank: null })] })],
    }, { targetVersion: '8.0' });
    assert.equal(change(appended, 't.column.alter.s').defaultChecked, true);

    const reordered = diffSchema({
      tables: [table({ name: 't', primaryKey: ['id'], columns: [id, column({ name: 's', ordinal: 2, typeSql: "enum('b','a')", family: 'enum', enumMembers: ['b', 'a'], integerRank: null })] })],
    }, {
      tables: [table({ name: 't', primaryKey: ['id'], columns: [id, column({ name: 's', ordinal: 2, typeSql: "enum('a','b')", family: 'enum', enumMembers: ['a', 'b'], integerRank: null })] })],
    }, { targetVersion: '8.0' });
    assert.equal(change(reordered, 't.column.alter.s').defaultChecked, false);
  });

  it('ignores integer display width because both sides use the same type clause', () => {
    const source = table({ name: 't', primaryKey: ['id'], columns: [column({ name: 'id', typeSql: 'int' })] });
    const target = table({ name: 't', primaryKey: ['id'], columns: [column({ name: 'id', typeSql: 'int' })] });
    assert.deepEqual(diffSchema({ tables: [source] }, { tables: [target] }, { targetVersion: '8.0' }), []);
  });

  it('moves a column when only its order changed', () => {
    const id = column({ name: 'id', ordinal: 1 });
    const name = column({ name: 'name', ordinal: 2, typeSql: 'varchar(10)', family: 'string', length: 10, charset: 'utf8mb4', integerRank: null });
    const source = table({ name: 't', primaryKey: ['id'], columns: [name, { ...id, ordinal: 2 }] });
    const target = table({ name: 't', primaryKey: ['id'], columns: [{ ...id, ordinal: 1 }, { ...name, ordinal: 2 }] });
    // Fix ordinals explicitly: source order is name then id, so name is FIRST.
    source.columns = [
      { ...name, ordinal: 1 },
      { ...id, ordinal: 2 },
    ];
    target.columns = [
      { ...id, ordinal: 1 },
      { ...name, ordinal: 2 },
    ];
    const found = change(diffSchema({ tables: [source] }, { tables: [target] }, { targetVersion: '8.0' }), 't.column.alter.name');
    assert.match(found.statements[0], /FIRST/);
  });

  it('uses the column precision for CURRENT_TIMESTAMP instead of an expression default', () => {
    const id = column({ name: 'id' });
    const sourceCol = column({
      name: 'updated_at',
      ordinal: 2,
      typeSql: 'datetime(3)',
      family: 'temporal',
      integerRank: null,
      defaultSql: 'CURRENT_TIMESTAMP(3)',
      defaultIsExpression: true,
      onUpdateCurrentTimestamp: true,
    });
    const targetCol = column({
      name: 'updated_at',
      ordinal: 2,
      typeSql: 'datetime(3)',
      family: 'temporal',
      integerRank: null,
    });
    const found = change(diffSchema({
      tables: [table({ name: 't', primaryKey: ['id'], columns: [id, sourceCol] })],
    }, {
      tables: [table({ name: 't', primaryKey: ['id'], columns: [id, targetCol] })],
    }, { targetVersion: '8.0' }), 't.column.alter.updated_at');
    assert.match(found.statements[0], /DEFAULT CURRENT_TIMESTAMP\(3\) ON UPDATE CURRENT_TIMESTAMP\(3\)/);
    assert.doesNotMatch(found.statements[0], /DEFAULT \(CURRENT_TIMESTAMP/);
  });

  it('treats ON UPDATE and INVISIBLE as column changes', () => {
    const id = column({ name: 'id' });
    const sourceCol = column({ name: 'updated', ordinal: 2, typeSql: 'timestamp', family: 'temporal', integerRank: null, nullable: true, onUpdateCurrentTimestamp: true, invisible: true });
    const targetCol = column({ name: 'updated', ordinal: 2, typeSql: 'timestamp', family: 'temporal', integerRank: null, nullable: true });
    const changes = diffSchema({
      tables: [table({ name: 't', primaryKey: ['id'], columns: [id, sourceCol] })],
    }, {
      tables: [table({ name: 't', primaryKey: ['id'], columns: [id, targetCol] })],
    }, { targetVersion: '8.0' });
    const found = change(changes, 't.column.alter.updated');
    assert.match(found.statements[0], /ON UPDATE CURRENT_TIMESTAMP/);
    assert.match(found.statements[0], /INVISIBLE/);
  });

  it('shows a cross-database foreign key without SQL', () => {
    const source = table({
      name: 'child',
      columns: [column({ name: 'id' })],
      primaryKey: ['id'],
      foreignKeys: [{
        name: 'fk_other',
        columns: ['id'],
        referencedSchema: 'other',
        referencedTable: 'parent',
        referencedColumns: ['id'],
        onUpdate: 'RESTRICT',
        onDelete: 'RESTRICT',
        crossDatabase: true,
      }],
    });
    const found = change(diffSchema({ tables: [source] }, { tables: [] }, { targetVersion: '8.0' }), 'child.foreignKey.unsupported.fk_other');
    assert.equal(found.status, 'unsupported');
    assert.equal(found.checkable, false);
    assert.deepEqual(found.statements, []);
  });

  it('blocks an expression default when the target is MySQL 5.7', () => {
    const source = table({
      name: 't',
      primaryKey: ['id'],
      columns: [column({ name: 'id' }), column({ name: 'n', ordinal: 2, defaultSql: 'id + 1', defaultIsExpression: true, nullable: true })],
    });
    const target = table({ name: 't', primaryKey: ['id'], columns: [column({ name: 'id' })] });
    const found = change(diffSchema({ tables: [source] }, { tables: [target] }, { targetVersion: '5.7' }), 't.column.create.n');
    assert.equal(found.status, 'error');
    assert.equal(found.checkable, false);
    assert.deepEqual(found.statements, []);
  });

  it('checks a new index and leaves a dropped index unchecked', () => {
    const cols = [column({ name: 'id' }), column({ name: 'name', ordinal: 2, typeSql: 'varchar(10)', family: 'string', length: 10, integerRank: null })];
    const idx = index({ name: 'idx_name', columns: [{ name: 'name', prefixLength: null, direction: 'ASC', expression: null }] });
    const withIndex = table({ name: 't', columns: cols, primaryKey: ['id'], indexes: [idx] });
    const plain = table({ name: 't', columns: cols, primaryKey: ['id'] });
    assert.equal(change(diffSchema({ tables: [withIndex] }, { tables: [plain] }, { targetVersion: '8.0' }), 't.index.create.idx_name').defaultChecked, true);
    assert.equal(change(diffSchema({ tables: [plain] }, { tables: [withIndex] }, { targetVersion: '8.0' }), 't.index.drop.idx_name').defaultChecked, false);
  });

  it('marks a charset change as dangerous and says a type change may lock writes', () => {
    const id = column({ name: 'id' });
    const source = table({
      name: 't',
      primaryKey: ['id'],
      columns: [id, column({ name: 'name', ordinal: 2, typeSql: 'varchar(10)', family: 'string', length: 10, charset: 'utf8mb4', integerRank: null })],
    });
    const target = table({
      name: 't',
      primaryKey: ['id'],
      columns: [id, column({ name: 'name', ordinal: 2, typeSql: 'varchar(10)', family: 'string', length: 10, charset: 'latin1', integerRank: null })],
    });
    const found = change(diffSchema({ tables: [source] }, { tables: [target] }, { targetVersion: '8.0' }), 't.column.alter.name');
    assert.equal(found.defaultChecked, false);
    assert.equal(found.mayLockTable, true);
  });

  it('shows a check constraint as unsupported', () => {
    const source = table({
      name: 't',
      primaryKey: ['id'],
      columns: [column({ name: 'id' })],
      checks: [{ name: 'n_positive', expression: 'id > 0' }],
    });
    const found = change(diffSchema({ tables: [source] }, { tables: [] }, { targetVersion: '8.0' }), 't.check.unsupported.n_positive');
    assert.equal(found.status, 'unsupported');
    assert.deepEqual(found.statements, []);
  });
});

describe('planSchemaSql', () => {
  it('creates a referenced table before the table that points at it, and adds the foreign key after both', () => {
    const parent = table({ name: 'parent', columns: [column({ name: 'id' })], primaryKey: ['id'] });
    const child = table({
      name: 'child',
      columns: [column({ name: 'id' }), column({ name: 'parent_id', ordinal: 2 })],
      primaryKey: ['id'],
      foreignKeys: [{
        name: 'fk_parent',
        columns: ['parent_id'],
        referencedSchema: 'app',
        referencedTable: 'parent',
        referencedColumns: ['id'],
        onUpdate: 'RESTRICT',
        onDelete: 'RESTRICT',
        crossDatabase: false,
      }],
    });
    const changes = diffSchema({ tables: [parent, child] }, { tables: [] }, { targetVersion: '8.0' });
    const selected = new Set(changes.filter((item) => item.statements.length > 0).map((item) => item.id));
    const sql = planSchemaSql(changes, selected);
    const createParent = sql.findIndex((statement) => statement.startsWith('CREATE TABLE `parent`'));
    const createChild = sql.findIndex((statement) => statement.startsWith('CREATE TABLE `child`'));
    const addFk = sql.findIndex((statement) => statement.includes('ADD CONSTRAINT `fk_parent`'));
    assert.ok(createParent >= 0 && createParent < createChild);
    assert.ok(createChild < addFk);
  });

  it('omits other statements for a table that is being dropped', () => {
    const target = table({
      name: 't',
      columns: [column({ name: 'id' }), column({ name: 'name', ordinal: 2, typeSql: 'varchar(10)', family: 'string', length: 10, integerRank: null })],
      primaryKey: ['id'],
    });
    const changes = diffSchema({ tables: [] }, { tables: [target] }, { targetVersion: '8.0' });
    const sql = planSchemaSql(changes, new Set(changes.map((item) => item.id)));
    assert.deepEqual(sql, ['DROP TABLE `t`']);
  });

  it('refuses a foreign key whose referenced table is neither on the target nor being created', () => {
    const child = table({
      name: 'child',
      columns: [column({ name: 'id' }), column({ name: 'parent_id', ordinal: 2 })],
      primaryKey: ['id'],
      foreignKeys: [{
        name: 'fk_parent',
        columns: ['parent_id'],
        referencedSchema: 'app',
        referencedTable: 'parent',
        referencedColumns: ['id'],
        onUpdate: 'RESTRICT',
        onDelete: 'RESTRICT',
        crossDatabase: false,
      }],
    });
    const changes = diffSchema({ tables: [child] }, { tables: [] }, { targetVersion: '8.0' });
    const withoutParent = new Set(['child.table.create', 'child.foreignKey.create.fk_parent']);
    const sql = planSchemaSql(changes, withoutParent, { existingTargetTables: [] });
    assert.equal(sql.some((statement) => statement.includes('FOREIGN KEY')), false);
    assert.equal(sql.some((statement) => statement.startsWith('CREATE TABLE `child`')), true);
  });
});
