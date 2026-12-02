const api = window.dumpdiff;
const state = {
  sources: [],
  selectedId: '',
  changes: [],
  targetTables: [],
};

const fields = ['name', 'host', 'port', 'user', 'password', 'tls'].reduce((result, id) => {
  result[id] = document.getElementById(id);
  return result;
}, {});

function showPage(name) {
  document.getElementById('page-sources').classList.toggle('active', name === 'sources');
  document.getElementById('page-sync').classList.toggle('active', name === 'sync');
  document.getElementById('tab-sources').classList.toggle('active', name === 'sources');
  document.getElementById('tab-sync').classList.toggle('active', name === 'sync');
}

function selectedIds() {
  return [...document.querySelectorAll('.change input:checked')].map((input) => input.value);
}

function formSource() {
  return {
    id: state.selectedId || undefined,
    name: fields.name.value,
    host: fields.host.value,
    port: Number(fields.port.value),
    user: fields.user.value,
    password: fields.password.value,
    tls: fields.tls.value,
  };
}

function resetEditor() {
  state.selectedId = '';
  fields.name.value = '';
  fields.host.value = '127.0.0.1';
  fields.port.value = '3306';
  fields.user.value = 'root';
  fields.password.value = '';
  fields.tls.value = 'off';
  document.getElementById('editor-title').textContent = '新建数据源';
  renderSources();
}

function optionLabel(source) {
  return `${source.name}（${source.user}@${source.host}）`;
}

function fillSourceSelects() {
  for (const id of ['source-connection', 'target-connection']) {
    const select = document.getElementById(id);
    const current = select.value;
    select.replaceChildren();
    for (const source of state.sources) {
      const option = document.createElement('option');
      option.value = source.id;
      option.textContent = optionLabel(source);
      select.append(option);
    }
    if (current) select.value = current;
  }
  updatePasswordPrompts();
}

function updatePasswordPrompts() {
  for (const prefix of ['source', 'target']) {
    const id = document.getElementById(`${prefix}-connection`).value;
    const source = state.sources.find((item) => item.id === id);
    const needsPassword = Boolean(source && !source.hasPassword);
    document.getElementById(`${prefix}-password-label`).hidden = !needsPassword;
    const password = document.getElementById(`${prefix}-password`);
    password.hidden = !needsPassword;
    if (!needsPassword) password.value = '';
  }
}

function renderSources() {
  const list = document.getElementById('source-list');
  list.replaceChildren();
  if (state.sources.length === 0) {
    const empty = document.createElement('li');
    empty.textContent = '还没有数据源';
    list.append(empty);
  }
  for (const source of state.sources) {
    const item = document.createElement('li');
    const title = document.createElement('div');
    title.textContent = source.name;
    const detail = document.createElement('small');
    detail.textContent = `${source.user}@${source.host}:${source.port}${source.hasPassword ? ' · 已保存密码' : ' · 使用时输入密码'}`;
    item.append(title, detail);
    if (source.id === state.selectedId) item.classList.add('active');
    item.addEventListener('click', () => {
      state.selectedId = source.id;
      fields.name.value = source.name;
      fields.host.value = source.host;
      fields.port.value = String(source.port);
      fields.user.value = source.user;
      fields.tls.value = source.tls;
      fields.password.value = '';
      document.getElementById('editor-title').textContent = '编辑数据源';
      renderSources();
    });
    list.append(item);
  }
  fillSourceSelects();
}

function changeLabel(change) {
  return change.summary.replace(`${change.table}.`, '');
}

function renderChanges() {
  const root = document.getElementById('changes');
  root.replaceChildren();
  if (state.changes.length === 0) return;

  const selectAllRow = document.createElement('label');
  selectAllRow.className = 'select-all';
  const selectAll = document.createElement('input');
  selectAll.id = 'select-all';
  selectAll.type = 'checkbox';
  selectAll.addEventListener('change', () => {
    for (const box of document.querySelectorAll('.change input[type="checkbox"]:not(:disabled)')) {
      box.checked = selectAll.checked;
    }
    selectAll.indeterminate = false;
    updateConfirm();
  });
  const selectAllText = document.createElement('span');
  selectAllText.textContent = '全选';
  selectAllRow.append(selectAll, selectAllText);
  root.append(selectAllRow);

  const groups = new Map();
  for (const change of state.changes) {
    const list = groups.get(change.table) ?? [];
    list.push(change);
    groups.set(change.table, list);
  }
  for (const [table, changes] of groups) {
    const group = document.createElement('section');
    group.className = 'table-group';
    const heading = document.createElement('h3');
    heading.textContent = table;
    const count = document.createElement('span');
    count.className = 'count';
    count.textContent = `${changes.length} 项变化`;
    heading.append(count);
    group.append(heading);
    for (const change of changes) group.append(changeRow(change));
    root.append(group);
  }
  updateConfirm();
}

function changeRow(change) {
  const row = document.createElement('div');
  row.className = 'change';
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.value = change.id;
  const enabled = change.checkable && change.status === 'ready' && change.statements.length > 0;
  checkbox.disabled = !enabled;
  checkbox.checked = enabled && change.defaultChecked;
  checkbox.addEventListener('change', updateConfirm);
  const text = document.createElement('div');
  const title = document.createElement('div');
  title.textContent = changeLabel(change);
  const detail = document.createElement('small');
  const notes = [change.message, change.mayLockTable ? '可能堵住目标表的写入' : ''].filter(Boolean);
  detail.textContent = notes.join(' · ');
  text.append(title, detail);
  const badge = document.createElement('small');
  badge.textContent = change.status === 'ready' ? (change.defaultChecked ? '默认执行' : '默认不执行') : change.status === 'error' ? '不能执行' : '只展示';
  if (!change.defaultChecked) badge.className = 'danger';
  row.append(checkbox, text, badge);
  return row;
}

function updateConfirm() {
  const selected = new Set(selectedIds());
  const needs = state.changes.some((change) => selected.has(change.id) && !change.defaultChecked);
  document.getElementById('confirm-label').hidden = !needs;
  const selectAll = document.getElementById('select-all');
  if (!selectAll) return;
  const boxes = [...document.querySelectorAll('.change input[type="checkbox"]:not(:disabled)')];
  const checked = boxes.filter((box) => box.checked).length;
  selectAll.checked = boxes.length > 0 && checked === boxes.length;
  selectAll.indeterminate = checked > 0 && checked < boxes.length;
  selectAll.disabled = boxes.length === 0;
}

async function refresh() {
  state.sources = await api.listConnections();
  renderSources();
}

function side(prefix) {
  return {
    id: document.getElementById(`${prefix}-connection`).value,
    database: document.getElementById(`${prefix}-database`).value,
    password: document.getElementById(`${prefix}-password`).value,
  };
}

function fillDatabases(select, names) {
  select.replaceChildren();
  for (const name of names) {
    const option = document.createElement('option');
    option.value = name;
    option.textContent = name;
    select.append(option);
  }
}

function notice(message) {
  document.getElementById('source-notice').textContent = message;
}

document.getElementById('tab-sources').addEventListener('click', () => showPage('sources'));
document.getElementById('tab-sync').addEventListener('click', () => showPage('sync'));
document.getElementById('source-connection').addEventListener('change', updatePasswordPrompts);
document.getElementById('target-connection').addEventListener('change', updatePasswordPrompts);
document.getElementById('create').addEventListener('click', resetEditor);

document.getElementById('save').addEventListener('click', async () => {
  try {
    const saved = await api.saveConnection(formSource());
    state.selectedId = saved.id;
    fields.password.value = '';
    document.getElementById('editor-title').textContent = '编辑数据源';
    await refresh();
    notice(`已保存 ${saved.name}`);
  } catch (error) {
    notice(error.message);
  }
});

document.getElementById('remove').addEventListener('click', async () => {
  if (!state.selectedId) return;
  state.sources = await api.deleteConnection(state.selectedId);
  resetEditor();
  notice('已删除这条数据源');
});

document.getElementById('test').addEventListener('click', async () => {
  try {
    const result = await api.testConnection(formSource());
    notice(`连接成功，服务器版本 ${result.version}`);
  } catch (error) {
    notice(error.message);
  }
});

document.getElementById('load-databases').addEventListener('click', async () => {
  try {
    const source = side('source');
    const target = side('target');
    const [sourceDatabases, targetDatabases] = await Promise.all([
      api.listDatabases({ id: source.id, password: source.password }),
      api.listDatabases({ id: target.id, password: target.password }),
    ]);
    fillDatabases(document.getElementById('source-database'), sourceDatabases);
    fillDatabases(document.getElementById('target-database'), targetDatabases);
    show(`源库 ${sourceDatabases.length} 个，目标库 ${targetDatabases.length} 个。`);
  } catch (error) {
    show(error.message);
  }
});

document.getElementById('compare').addEventListener('click', async () => {
  try {
    const source = side('source');
    const target = side('target');
    const result = await api.compareSchema({
      sourceId: source.id,
      targetId: target.id,
      sourceDatabase: source.database,
      targetDatabase: target.database,
      sourcePassword: source.password,
      targetPassword: target.password,
    });
    state.changes = result.changes;
    state.targetTables = result.targetTables;
    renderChanges();
    document.getElementById('sql').textContent = result.changes.length === 0 ? '没有结构差异。' : '比较完成。勾选后可以预览 SQL。';
  } catch (error) {
    show(error.message);
  }
});

document.getElementById('preview').addEventListener('click', async () => {
  const sql = await api.planSchema({
    changes: state.changes,
    selectedIds: selectedIds(),
    targetTables: state.targetTables,
  });
  document.getElementById('sql').textContent = sql.length ? sql.join('\n\n') : '没有选中的 SQL。';
});

document.getElementById('execute').addEventListener('click', async () => {
  const target = side('target');
  try {
    const results = await api.executeSchema({
      connectionId: target.id,
      database: target.database,
      password: target.password,
      confirmName: document.getElementById('confirm-name').value,
      changes: state.changes,
      selectedIds: selectedIds(),
      targetTables: state.targetTables,
    });
    document.getElementById('sql').textContent = results.length
      ? results.map((result) => `${result.ok ? '成功' : '失败'} ${result.message}\n${result.statement}`).join('\n\n')
      : '没有执行任何语句。';
  } catch (error) {
    show(error.message);
  }
});

function show(message) {
  document.getElementById('sql').textContent = message;
}

api.onCreateSource(() => {
  showPage('sources');
  resetEditor();
  fields.name.focus();
});

refresh().catch((error) => notice(error.message));
