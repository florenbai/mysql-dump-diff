import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assessDataTable, buildDataStatements, chunkChecksumSql, diffDataRows, orderTablesForData } from '../../src/engine/dataDiff.ts';
import { column, table } from './helpers.ts';

function pair() {
  const id = column({ name: 'id', ordinal: 1, autoIncrement: true });
  const name = column({ name: 'name', ordinal: 2, typeSql: 'varchar(20)', family: 'string', length: 20, charset: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci', nullable: true, integerRank: null });
  return { id, name };
}

describe('assessDataTable', () => {
  it('rejects a table without a primary key', () => {
    const { name } = pair();
    const result = assessDataTable(
      table({ name: 't', columns: [name] }),
      table({ name: 't', columns: [name] }),
    );
    assert.equal(result.eligible, false);
    assert.equal(result.reason, 'no_primary_key');
  });

  it('rejects a primary key whose type or charset differs', () => {
    const source = table({
      name: 't',
      primaryKey: ['id'],
      columns: [column({ name: 'id', typeSql: 'varchar(10)', family: 'string', length: 10, charset: 'utf8mb4', integerRank: null })],
    });
    const target = table({
      name: 't',
      primaryKey: ['id'],
      columns: [column({ name: 'id', typeSql: 'varchar(10)', family: 'string', length: 10, charset: 'latin1', integerRank: null })],
    });
    assert.equal(assessDataTable(source, target).reason, 'schema_mismatch');
  });

  it('rejects a generated primary key', () => {
    const source = table({
      name: 't',
      primaryKey: ['id'],
      columns: [column({ name: 'id', generatedSql: '1', generatedStored: true })],
    });
    const target = table({
      name: 't',
      primaryKey: ['id'],
      columns: [column({ name: 'id', generatedSql: '1', generatedStored: true })],
    });
    assert.equal(assessDataTable(source, target).eligible, false);
  });

  it('allows data sync when only non-blocking attributes differ', () => {
    const { id, name } = pair();
    const source = table({
      name: 't',
      engine: 'MyISAM',
      charset: 'latin1',
      primaryKey: ['id'],
      columns: [
        id,
        { ...name, ordinal: 3, invisible: true, comment: 'a', defaultSql: "'x'", collation: 'utf8mb4_general_ci' },
        column({ name: 'calc', ordinal: 2, generatedSql: '1', generatedStored: true, integerRank: null, typeSql: 'int' }),
      ],
    });
    const target = table({
      name: 't',
      engine: 'InnoDB',
      charset: 'utf8mb4',
      primaryKey: ['id'],
      columns: [
        id,
        { ...name, ordinal: 2, invisible: false, comment: 'b', defaultSql: null, collation: 'utf8mb4_0900_ai_ci' },
        column({ name: 'calc', ordinal: 3, generatedSql: '2', generatedStored: false, integerRank: null, typeSql: 'int' }),
      ],
    });
    const result = assessDataTable(source, target);
    assert.equal(result.eligible, true);
    assert.deepEqual(result.writeColumns, ['name']);
  });

  it('rejects a missing column, a type mismatch, or an effective charset mismatch', () => {
    const { id, name } = pair();
    const source = table({ name: 't', primaryKey: ['id'], columns: [id, name] });
    const missing = table({ name: 't', primaryKey: ['id'], columns: [id] });
    assert.equal(assessDataTable(source, missing).reason, 'schema_mismatch');

    const wider = table({ name: 't', primaryKey: ['id'], columns: [id, { ...name, length: 40, typeSql: 'varchar(40)' }] });
    assert.equal(assessDataTable(source, wider).reason, 'schema_mismatch');

    const otherCharset = table({ name: 't', primaryKey: ['id'], columns: [id, { ...name, charset: 'utf8mb3' }] });
    assert.equal(assessDataTable(source, otherCharset).reason, 'schema_mismatch');
  });
});

describe('buildDataStatements', () => {
  it('inserts source primary keys, updates every ordinary column, and leaves deletes unchecked', () => {
    const plan = buildDataStatements({
      table: 't',
      primaryKey: ['id'],
      columns: ['id', 'name'],
      rows: [
        { action: 'insert', primaryKey: { id: 1 }, values: { id: 1, name: 'a' } },
        { action: 'update', primaryKey: { id: 2 }, values: { id: 2, name: 'b' } },
        { action: 'delete', primaryKey: { id: 3 }, values: { id: 3, name: null } },
      ],
    });
    assert.equal(plan.changes[0].defaultChecked, true);
    assert.equal(plan.changes[1].defaultChecked, true);
    assert.equal(plan.changes[2].defaultChecked, false);
    const selected = new Set(plan.changes.filter((change) => change.defaultChecked).map((change) => change.id));
    const sql = plan.statements(selected, { batchSize: 500 });
    assert.match(sql[0], /INSERT INTO `t` \(`id`, `name`\) VALUES \(1, 'a'\)/);
    assert.match(sql[1], /UPDATE `t` SET `name`='b' WHERE `id`=1|UPDATE `t` SET `name`='b' WHERE `id`=2/);
    assert.equal(sql.some((statement) => statement.startsWith('DELETE')), false);
  });

  it('does not emit an update when the ordinary columns already match', () => {
    const changes = diffDataRows({
      primaryKey: ['id'],
      writeColumns: ['name'],
      sourceRows: [{ id: 1, name: 'a' }],
      targetRows: [{ id: 1, name: 'a' }],
    });
    assert.deepEqual(changes, []);
  });

  it('treats null and an empty string as different values', () => {
    const changes = diffDataRows({
      primaryKey: ['id'],
      writeColumns: ['name'],
      sourceRows: [{ id: 1, name: '' }],
      targetRows: [{ id: 1, name: null }],
    });
    assert.equal(changes.length, 1);
    assert.equal(changes[0].action, 'update');
  });

  it('splits inserts into batches of 500 and again when a statement would exceed the packet', () => {
    const rows = Array.from({ length: 501 }, (_, index) => ({
      action: 'insert' as const,
      primaryKey: { id: index + 1 },
      values: { id: index + 1, name: 'a' },
    }));
    const plan = buildDataStatements({ table: 't', primaryKey: ['id'], columns: ['id', 'name'], rows });
    const selected = new Set(plan.changes.map((change) => change.id));
    const batched = plan.statements(selected, { batchSize: 500, maxPacketBytes: 1_000_000 });
    assert.equal(batched.length, 2);
    assert.equal(batched[0].split('), (').length, 500);

    const wide = buildDataStatements({
      table: 't',
      primaryKey: ['id'],
      columns: ['id', 'name'],
      rows: [
        { action: 'insert', primaryKey: { id: 1 }, values: { id: 1, name: 'a'.repeat(40) } },
        { action: 'insert', primaryKey: { id: 2 }, values: { id: 2, name: 'b'.repeat(40) } },
      ],
    });
    const split = wide.statements(new Set(wide.changes.map((change) => change.id)), { batchSize: 500, maxPacketBytes: 80 });
    assert.equal(split.length, 2);
  });
});

describe('orderTablesForData', () => {
  it('writes parents before children and deletes children before parents', () => {
    const tables = [
      { name: 'child', references: ['parent'] },
      { name: 'parent', references: [] },
    ];
    assert.deepEqual(orderTablesForData(tables, 'write'), ['parent', 'child']);
    assert.deepEqual(orderTablesForData(tables, 'delete'), ['child', 'parent']);
  });
});

describe('chunkChecksumSql', () => {
  it('folds row MD5 values on the server and reads binary columns as hex', () => {
    const sql = chunkChecksumSql({
      table: 't',
      primaryKey: ['id'],
      columns: [
        { name: 'id', binary: false },
        { name: 'blob_col', binary: true },
      ],
      after: null,
      limit: 10_000,
    });
    assert.match(sql, /MD5\(/);
    assert.match(sql, /BIT_XOR/);
    assert.match(sql, /HEX\(`blob_col`\)/);
    assert.match(sql, /LIMIT 10000/);
  });
});
