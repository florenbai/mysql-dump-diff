import { app, BrowserWindow, ipcMain, Menu, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConnectionStore } from '../dist/app/connectionStore.js';
import { needsTypedConfirmation, planSchemaSql } from '../dist/engine/schemaDiff.js';
import { compareLiveSchemas, executeSchemaStatements, listUserDatabases, testMysql } from '../dist/mysql/session.js';

const root = path.dirname(fileURLToPath(import.meta.url));

function createWindow() {
  const window = new BrowserWindow({
    width: 1180,
    height: 800,
    title: 'DumpDiff',
    webPreferences: {
      preload: path.join(root, 'preload.cjs'),
      contextIsolation: true,
    },
  });
  window.loadFile(path.join(root, 'index.html'));
  return window;
}

function installMenu() {
  const menu = Menu.buildFromTemplate([
    {
      label: '数据源',
      submenu: [
        {
          label: '创建数据源',
          accelerator: 'CmdOrCtrl+N',
          click: () => {
            const window = BrowserWindow.getAllWindows()[0] ?? createWindow();
            const send = () => window.webContents.send('sources:create');
            if (window.webContents.isLoading()) window.webContents.once('did-finish-load', send);
            else send();
          },
        },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' },
      ],
    },
  ]);
  Menu.setApplicationMenu(menu);
}

function endpointFrom(connection, password) {
  return {
    host: connection.host,
    port: Number(connection.port),
    user: connection.user,
    password: password ?? '',
    tls: connection.tls,
  };
}

app.whenReady().then(async () => {
  const directory = path.join(app.getPath('userData'), 'dumpdiff');
  const encryptionAvailable = await safeStorage.isAsyncEncryptionAvailable();
  const store = createConnectionStore(directory, {
    available: encryptionAvailable,
    encrypt: (value) => safeStorage.encryptString(value),
    decrypt: (value) => safeStorage.decryptString(value),
  });

  function passwordFor(id, typed) {
    if (typed) return typed;
    return store.password(id) ?? '';
  }

  function requireConnection(id) {
    const connection = store.list().find((item) => item.id === id);
    if (!connection) throw new Error('找不到这个数据源。');
    return connection;
  }

  ipcMain.handle('connections:list', () => store.list());
  ipcMain.handle('connections:save', (_event, input) => store.save(input));
  ipcMain.handle('connections:delete', (_event, id) => {
    store.delete(id);
    return store.list();
  });
  ipcMain.handle('connections:test', async (_event, input) => {
    const saved = input.id ? requireConnection(input.id) : null;
    const connection = saved ? { ...saved, ...input, tls: input.tls || saved.tls } : input;
    return testMysql(endpointFrom(connection, passwordFor(input.id, input.password)));
  });
  ipcMain.handle('databases:list', async (_event, input) => {
    const connection = requireConnection(input.id);
    return listUserDatabases(endpointFrom(connection, passwordFor(input.id, input.password)));
  });
  ipcMain.handle('schema:compare', async (_event, input) => {
    const source = requireConnection(input.sourceId);
    const target = requireConnection(input.targetId);
    return compareLiveSchemas(
      { ...endpointFrom(source, passwordFor(input.sourceId, input.sourcePassword)), database: input.sourceDatabase },
      { ...endpointFrom(target, passwordFor(input.targetId, input.targetPassword)), database: input.targetDatabase },
    );
  });
  ipcMain.handle('schema:plan', (_event, input) => planSchemaSql(input.changes, new Set(input.selectedIds), {
    existingTargetTables: input.targetTables,
  }));
  ipcMain.handle('schema:execute', async (_event, input) => {
    const selected = new Set(input.selectedIds);
    if (needsTypedConfirmation(input.changes, selected) && input.confirmName !== input.database) {
      throw new Error('这次包含默认不勾选的变更，请输入目标数据库名。');
    }
    const statements = planSchemaSql(input.changes, selected, { existingTargetTables: input.targetTables });
    if (statements.length === 0) return [];
    const connection = requireConnection(input.connectionId);
    const results = await executeSchemaStatements(
      { ...endpointFrom(connection, passwordFor(input.connectionId, input.password)), database: input.database },
      statements,
    );
    const logPath = path.join(directory, 'execution-log.jsonl');
    const lines = results.map((result) => JSON.stringify({ at: new Date().toISOString(), database: input.database, ...result }));
    fs.appendFileSync(logPath, `${lines.join('\n')}\n`);
    return results;
  });

  createWindow();
  installMenu();
  if (process.env.DUMPDIFF_SMOKE === '1') setTimeout(() => app.exit(0), 800);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
