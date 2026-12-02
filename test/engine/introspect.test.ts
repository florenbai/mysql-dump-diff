import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diffSchema } from '../../src/engine/schemaDiff.ts';
import { isUserDatabase, mapSchema, parseServerVersion } from '../../src/engine/introspect.ts';
import { loadSchema } from '../../src/mysql/loadSchema.ts';
import type { ColumnRow, ForeignKeyRow, IndexRow, TableRow } from '../../src/engine/introspect.ts';

function column(overrides: Partial<ColumnRow>): ColumnRow {
  return {
    tableName: 't',
    columnName: 'id',
    ordinal: 1,
    columnType: 'int',
    dataType: 'int',
    charLength: null,
    numericPrecision: 10,
    numericScale: 0,
    nullable: false,
    columnDefault: null,
    extra: '',
    comment: '',
    charset: null,
    collation: null,
    generationExpression: null,
    ...overrides,
  };
}

describe('parseServerVersion', () => {
  it('accepts MySQL 8 and 5.7', () => {
    assert.deepEqual(parseServerVersion('8.0.36'), { ok: true, version: '8.0' });
    assert.deepEqual(parseServerVersion('5.7.44-log'), { ok: true, version: '5.7' });
    assert.deepEqual(parseServerVersion('8.4.4'), { ok: true, version: '8.0' });
  });

  it('rejects MariaDB', () => {
    const result = parseServerVersion('10.11.6-MariaDB');
    assert.equal(result.ok, false);
  });
});

describe('isUserDatabase', () => {
  it('hides the system schemas', () => {
    assert.equal(isUserDatabase('app'), true);
    for (const name of ['information_schema', 'performance_schema', 'mysql', 'sys', 'MySQL']) {
      assert.equal(isUserDatabase(name), false, name);
    }
  });
});

describe('mapSchema', () => {
  it('strips integer display width and keeps a varchar default quoted', () => {
    const schema = mapSchema('app', {
      tables: [{ tableName: 't', engine: 'InnoDB', collation: 'utf8mb4_0900_ai_ci', comment: '', charset: 'utf8mb4' }],
      columns: [
        column({ columnType: 'int(11)', dataType: 'int', extra: 'auto_increment' }),
        column({
          columnName: 'name',
          ordinal: 2,
          columnType: 'varchar(20)',
          dataType: 'varchar',
          charLength: 20,
          numericPrecision: null,
          numericScale: null,
          nullable: true,
          columnDefault: 'hello',
          charset: 'utf8mb4',
          collation: 'utf8mb4_0900_ai_ci',
        }),
      ],
      indexes: [{
        tableName: 't',
        indexName: 'PRIMARY',
        nonUnique: false,
        indexType: 'BTREE',
        seq: 1,
        columnName: 'id',
        subPart: null,
        direction: 'ASC',
        expression: null,
      }],
      foreignKeys: [],
      checks: [],
    });
    const plain = mapSchema('app', {
      tables: [{ tableName: 't', engine: 'InnoDB', collation: 'utf8mb4_0900_ai_ci', comment: '', charset: 'utf8mb4' }],
      columns: [column({ columnType: 'int', dataType: 'int', extra: 'auto_increment' })],
      indexes: [{
        tableName: 't', indexName: 'PRIMARY', nonUnique: false, indexType: 'BTREE', seq: 1, columnName: 'id', subPart: null, direction: 'ASC', expression: null,
      }],
      foreignKeys: [],
      checks: [],
    });
    assert.equal(schema.tables[0].columns[0].typeSql, 'int');
    assert.equal(schema.tables[0].columns[0].autoIncrement, true);
    assert.equal(schema.tables[0].columns[1].defaultSql, "'hello'");
    assert.equal(schema.tables[0].primaryKey.join(','), 'id');
    const columnChanges = diffSchema(schema, plain, { targetVersion: '8.0' }).filter((change) => change.kind === 'column' && change.id.endsWith('.id'));
    assert.deepEqual(columnChanges, []);
  });

  it('parses enum members, expression defaults, invisible columns, and cross-database foreign keys', () => {
    const foreignKey: ForeignKeyRow = {
      tableName: 'child',
      constraintName: 'fk_other',
      columnName: 'parent_id',
      ordinal: 1,
      referencedSchema: 'other',
      referencedTable: 'parent',
      referencedColumn: 'id',
      onUpdate: 'CASCADE',
      onDelete: 'RESTRICT',
    };
    const index: IndexRow = {
      tableName: 'child',
      indexName: 'idx_name',
      nonUnique: true,
      indexType: 'BTREE',
      seq: 1,
      columnName: 'name',
      subPart: 8,
      direction: 'ASC',
      expression: null,
    };
    const schema = mapSchema('app', {
      tables: [
        { tableName: 'child', engine: 'InnoDB', collation: 'utf8mb4_0900_ai_ci', comment: '子表', charset: 'utf8mb4' } satisfies TableRow,
      ],
      columns: [
        column({ tableName: 'child', columnType: "enum('a''b','c')", dataType: 'enum', extra: 'INVISIBLE', charset: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci' }),
        column({
          tableName: 'child',
          columnName: 'n',
          ordinal: 2,
          columnDefault: 'id + 1',
          extra: 'DEFAULT_GENERATED',
          nullable: true,
        }),
        column({
          tableName: 'child',
          columnName: 'updated',
          ordinal: 3,
          columnType: 'timestamp',
          dataType: 'timestamp',
          nullable: true,
          extra: 'on update CURRENT_TIMESTAMP',
        }),
      ],
      indexes: [index],
      foreignKeys: [foreignKey],
      checks: [{ tableName: 'child', name: 'n_positive', expression: 'n > 0' }],
    });
    const table = schema.tables[0];
    assert.deepEqual(table.columns[0].enumMembers, ["a'b", 'c']);
    assert.equal(table.columns[0].invisible, true);
    assert.equal(table.columns[1].defaultIsExpression, true);
    assert.equal(table.columns[1].defaultSql, 'id + 1');
    assert.equal(table.columns[2].onUpdateCurrentTimestamp, true);

    const timestamp = mapSchema('app', {
      tables: [{ tableName: 't', engine: 'InnoDB', collation: 'utf8mb4_0900_ai_ci', comment: '', charset: 'utf8mb4' }],
      columns: [column({
        columnName: 'updated_at',
        columnType: 'datetime(3)',
        dataType: 'datetime',
        nullable: false,
        columnDefault: 'CURRENT_TIMESTAMP(3)',
        extra: 'DEFAULT_GENERATED on update CURRENT_TIMESTAMP(3)',
      })],
      indexes: [],
      foreignKeys: [],
      checks: [],
    }).tables[0].columns[0];
    assert.equal(timestamp.defaultIsExpression, false);
    assert.equal(timestamp.defaultSql, 'CURRENT_TIMESTAMP(3)');
    assert.equal(timestamp.onUpdateCurrentTimestamp, true);
    assert.equal(table.indexes[0].columns[0].prefixLength, 8);
    assert.equal(table.foreignKeys[0].crossDatabase, true);
    assert.equal(table.foreignKeys[0].onUpdate, 'CASCADE');
    assert.equal(table.checks[0].name, 'n_positive');
    assert.equal(table.comment, '子表');
  });
});

describe('loadSchema', () => {
  it('continues when the server has no check-constraint table', async () => {
    const calls: string[] = [];
    const schema = await loadSchema(async (sql) => {
      calls.push(sql);
      if (sql.includes('CHECK_CONSTRAINTS')) throw new Error('unknown table');
      if (sql.includes('FROM information_schema.TABLES')) {
        return [{ tableName: 't', engine: 'InnoDB', collation: 'utf8mb4_0900_ai_ci', comment: '', charset: 'utf8mb4' }];
      }
      if (sql.includes('information_schema.COLUMNS')) return [column({ columnType: 'int', dataType: 'int' })];
      if (sql.includes('STATISTICS')) {
        return [{
          tableName: 't', indexName: 'PRIMARY', nonUnique: 0, indexType: 'BTREE', seq: 1, columnName: 'id', subPart: null, direction: 'A', expression: null,
        }];
      }
      return [];
    }, 'app');
    assert.equal(schema.tables[0].primaryKey[0], 'id');
    assert.deepEqual(schema.tables[0].checks, []);
    assert.ok(calls.some((sql) => sql.includes('CHECK_CONSTRAINTS')));
  });
});
