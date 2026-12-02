import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createConnectionStore } from '../../src/app/connectionStore.ts';
import { missingSchemaPrivileges } from '../../src/app/privileges.ts';
import { isSameDatabase } from '../../src/app/guard.ts';
import { needsTypedConfirmation } from '../../src/engine/schemaDiff.ts';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dumpdiff-'));
}

describe('createConnectionStore', () => {
  it('keeps the password out of the connection file and deletes it with the connection', () => {
    const dir = tempDir();
    const store = createConnectionStore(dir, {
      available: true,
      encrypt: (value) => Buffer.from(`enc:${value}`, 'utf8'),
      decrypt: (value) => Buffer.from(value).toString('utf8').replace(/^enc:/, ''),
    });
    const saved = store.save({
      name: '本机',
      host: '127.0.0.1',
      port: 3306,
      user: 'root',
      tls: 'off',
      password: 'secret',
    });
    const connectionsFile = fs.readFileSync(path.join(dir, 'connections.json'), 'utf8');
    assert.equal(connectionsFile.includes('secret'), false);
    assert.equal(store.password(saved.id), 'secret');
    store.delete(saved.id);
    assert.equal(store.password(saved.id), undefined);
    assert.deepEqual(store.list(), []);
  });

  it('saves a data source without the password when encryption is unavailable', () => {
    const store = createConnectionStore(tempDir(), {
      available: false,
      encrypt: () => Buffer.from(''),
      decrypt: () => '',
    });
    const saved = store.save({
      name: '本机',
      host: '127.0.0.1',
      port: 3306,
      user: 'root',
      tls: 'require',
      password: 'secret',
    });
    assert.equal(saved.hasPassword, false);
    assert.equal(store.password(saved.id), undefined);
  });

  it('keeps the saved password when an edit leaves it blank and replaces it when a new one is entered', () => {
    const store = createConnectionStore(tempDir(), {
      available: true,
      encrypt: (value) => Buffer.from(`enc:${value}`, 'utf8'),
      decrypt: (value) => Buffer.from(value).toString('utf8').replace(/^enc:/, ''),
    });
    const saved = store.save({
      name: '本机',
      host: '127.0.0.1',
      port: 3306,
      user: 'root',
      tls: 'off',
      password: 'secret',
    });
    store.save({ id: saved.id, name: '本机', host: '10.0.0.2', port: 3306, user: 'root', tls: 'off', password: '' });
    assert.equal(store.password(saved.id), 'secret');
    assert.equal(store.list()[0].host, '10.0.0.2');
    store.save({ id: saved.id, name: '本机', host: '10.0.0.2', port: 3306, user: 'root', tls: 'off', password: 'next' });
    assert.equal(store.password(saved.id), 'next');
  });

  it('rejects a new data source without a password and rejects a duplicate name', () => {
    const store = createConnectionStore(tempDir(), {
      available: true,
      encrypt: (value) => Buffer.from(`enc:${value}`, 'utf8'),
      decrypt: (value) => Buffer.from(value).toString('utf8').replace(/^enc:/, ''),
    });
    assert.throws(() => store.save({
      name: '本机',
      host: '127.0.0.1',
      port: 3306,
      user: 'root',
      tls: 'off',
      password: '',
    }), /密码/);
    store.save({ name: '本机', host: '127.0.0.1', port: 3306, user: 'root', tls: 'off', password: 'secret' });
    assert.throws(() => store.save({
      name: '本机',
      host: '10.0.0.8',
      port: 3307,
      user: 'other',
      tls: 'require',
      password: 'secret',
    }), /名称/);
    const second = store.save({
      name: '本机只读',
      host: '127.0.0.1',
      port: 3306,
      user: 'root',
      tls: 'off',
      password: 'other',
    });
    assert.equal(store.list().length, 2);
    assert.equal(second.host, '127.0.0.1');
  });
});

describe('missingSchemaPrivileges', () => {
  it('reports privileges the grant does not cover, and accepts ALL PRIVILEGES', () => {
    assert.deepEqual(missingSchemaPrivileges(
      ["GRANT SELECT ON `app`.* TO 'reader'@'%'"],
      'app',
      ['ALTER TABLE `t` DROP COLUMN `name`'],
    ), ['ALTER']);
    assert.deepEqual(missingSchemaPrivileges(
      ["GRANT ALL PRIVILEGES ON *.* TO 'admin'@'%'"],
      'app',
      ['DROP TABLE `t`'],
    ), []);
  });
});

describe('isSameDatabase', () => {
  it('matches server uuid plus database name', () => {
    assert.equal(isSameDatabase(
      { serverUuid: 'abc', database: 'app' },
      { serverUuid: 'abc', database: 'app' },
    ), true);
    assert.equal(isSameDatabase(
      { serverUuid: 'abc', database: 'app' },
      { serverUuid: 'abc', database: 'other' },
    ), false);
  });
});

describe('needsTypedConfirmation', () => {
  it('is required only when a selected change was unchecked by default', () => {
    const changes = [
      { id: 'create', defaultChecked: true, checkable: true, status: 'ready' as const },
      { id: 'drop', defaultChecked: false, checkable: true, status: 'ready' as const },
    ];
    assert.equal(needsTypedConfirmation(changes, new Set(['create'])), false);
    assert.equal(needsTypedConfirmation(changes, new Set(['drop'])), true);
  });
});
