import mysql from 'mysql2/promise';
import { isSameDatabase } from '../app/guard.js';
import { missingSchemaPrivileges } from '../app/privileges.js';
import { isUserDatabase, parseServerVersion } from '../engine/introspect.js';
import { diffSchema } from '../engine/schemaDiff.js';
import type { MysqlVersion, SchemaChange } from '../engine/types.js';
import type { TlsMode } from '../app/connectionStore.js';
import { loadSchema } from './loadSchema.js';

export interface MysqlEndpoint {
  host: string;
  port: number;
  user: string;
  password: string;
  tls: TlsMode;
}

export interface LiveSchemaDiff {
  targetVersion: MysqlVersion;
  changes: SchemaChange[];
  targetTables: string[];
}

export async function testMysql(endpoint: MysqlEndpoint): Promise<{ version: string }> {
  const connection = await openMysql(endpoint);
  try {
    const identity = await readIdentity(connection);
    const parsed = parseServerVersion(identity.version);
    if (!parsed.ok) throw new Error(parsed.message);
    return { version: identity.version };
  } finally {
    await connection.end();
  }
}

export async function listUserDatabases(endpoint: MysqlEndpoint): Promise<string[]> {
  const connection = await openMysql(endpoint);
  try {
    const rows = await queryRows(connection, 'SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME');
    return rows.map((row) => String(row.name)).filter(isUserDatabase);
  } finally {
    await connection.end();
  }
}

export async function compareLiveSchemas(
  source: MysqlEndpoint & { database: string },
  target: MysqlEndpoint & { database: string },
): Promise<LiveSchemaDiff> {
  const sourceConnection = await openMysql(source, source.database);
  const targetConnection = await openMysql(target, target.database);
  try {
    const sourceIdentity = await readIdentity(sourceConnection);
    const targetIdentity = await readIdentity(targetConnection);
    const sourceVersion = parseServerVersion(sourceIdentity.version);
    const targetVersion = parseServerVersion(targetIdentity.version);
    if (!sourceVersion.ok) throw new Error(`源库：${sourceVersion.message}`);
    if (!targetVersion.ok) throw new Error(`目标库：${targetVersion.message}`);
    if (isSameDatabase(
      { serverUuid: sourceIdentity.serverUuid, database: source.database },
      { serverUuid: targetIdentity.serverUuid, database: target.database },
    )) {
      throw new Error('源库和目标库是同一个库，不能同步。');
    }
    const sourceSchema = await loadSchema((sql, params) => queryRows(sourceConnection, sql, params), source.database);
    const targetSchema = await loadSchema((sql, params) => queryRows(targetConnection, sql, params), target.database);
    return {
      targetVersion: targetVersion.version,
      changes: diffSchema(sourceSchema, targetSchema, { targetVersion: targetVersion.version }),
      targetTables: targetSchema.tables.map((table) => table.name),
    };
  } finally {
    await sourceConnection.end();
    await targetConnection.end();
  }
}

export async function executeSchemaStatements(
  endpoint: MysqlEndpoint & { database: string },
  statements: string[],
): Promise<{ statement: string; ok: boolean; message: string }[]> {
  const connection = await openMysql(endpoint, endpoint.database);
  const results: { statement: string; ok: boolean; message: string }[] = [];
  try {
    const missing = await missingPrivileges(connection, endpoint.database, statements);
    if (missing.length > 0) {
      throw new Error(`目标账号缺少权限：${missing.join('、')}`);
    }
    for (const statement of statements) {
      try {
        await connection.query(statement);
        results.push({ statement, ok: true, message: '成功' });
      } catch (error) {
        results.push({ statement, ok: false, message: errorMessage(error) });
        break;
      }
    }
    return results;
  } finally {
    await connection.end();
  }
}

async function missingPrivileges(connection: SqlConnection, database: string, statements: string[]): Promise<string[]> {
  try {
    const rows = await queryRows(connection, 'SHOW GRANTS');
    const grants = rows.map((row) => String(Object.values(row)[0] ?? ''));
    return missingSchemaPrivileges(grants, database, statements);
  } catch {
    return [];
  }
}

async function readIdentity(connection: SqlConnection): Promise<{ version: string; serverUuid: string }> {
  const rows = await queryRows(connection, 'SELECT VERSION() AS version, @@server_uuid AS serverUuid');
  const row = rows[0] ?? {};
  return { version: String(row.version ?? ''), serverUuid: String(row.serverUuid ?? '') };
}

async function queryRows(connection: SqlConnection, sql: string, params: unknown[] = []): Promise<Record<string, unknown>[]> {
  const [rows] = await connection.query(sql, params);
  return rows as Record<string, unknown>[];
}

interface SqlConnection {
  query(sql: string, values?: unknown[]): Promise<[unknown, unknown]>;
  end(): Promise<void>;
}

function openMysql(endpoint: MysqlEndpoint, database?: string): Promise<SqlConnection> {
  return mysql.createConnection({
    host: endpoint.host,
    port: endpoint.port,
    user: endpoint.user,
    password: endpoint.password,
    database,
    charset: 'utf8mb4',
    connectTimeout: 10_000,
    multipleStatements: false,
    ssl: endpoint.tls === 'off' ? undefined : { rejectUnauthorized: endpoint.tls === 'require' },
  }) as Promise<SqlConnection>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
