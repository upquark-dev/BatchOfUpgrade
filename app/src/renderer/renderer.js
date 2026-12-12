/**
 * Renderer (Chromium) - presentation only.
 *
 * Three source tabs (winget / npm / Python package) share one table, one filter
 * and one selection model. The renderer holds no system privileges: it cannot
 * touch the filesystem or run any package manager. It asks the main process for
 * a scan and asks it to preview or write the .bat.
 *
 * Packages are referenced by their stable key (shipped with the package record),
 * so the main process and the renderer always agree on what is selected.
 */
const api = window.upgradeApi;

const TABS = ['winget', 'npm', 'pip'];

const COLUMNS = {
  winget: [
    ['name', '名称'],
    ['current', '当前版本'],
    ['latest', '可用版本'],
    ['detail', '源'],
    ['id', '包 ID'],
  ],
  npm: [
    ['name', '包名'],
    ['current', '当前版本'],
    ['latest', '可用版本'],
    ['detail', '作用域'],
  ],
  pip: [
    ['name', '包名'],
    ['current', '当前版本'],
    ['latest', '可用版本'],
    ['detail', '环境'],
  ],
};

const state = {
  tab: 'winget',
  sources: {
    winget: newSource(),
    npm: newSource(),
    pip: newSource(),
  },
  envs: [],
  envChecked: new Set(),
  envNote: '',
  indexes: [],
  indexId: 'default',
  /** An in-app upgrade is running. */
  runActive: false,
  /** The lines of the upgrade log panel. */
  runLines: [],
};

function newSource() {
  return {
    packages: [],
    checked: new Set(),
    filter: '',
    sortCol: '',
    sortRev: false,
    status: '准备中…',
    scanned: false,
    busy: false,
  };
}

const $ = (id) => document.getElementById(id);

const els = {
  rescan: $('rescan'),
  includeUnknown: $('includeUnknown'),
  status: $('status'),
  updateStatus: $('updateStatus'),
  checkUpdate: $('checkUpdate'),
  openSettings: $('openSettings'),
  closeSettings: $('closeSettings'),
  settingsModal: $('settingsModal'),
  envRow: $('envRow'),
  envList: $('envList'),
  envHint: $('envHint'),
  indexList: $('indexList'),
  indexHint: $('indexHint'),
  filter: $('filter'),
  clearFilter: $('clearFilter'),
  gridHead: $('gridHead'),
  rows: $('rows'),
  empty: $('empty'),
  selectAll: $('selectAll'),
  selectNone: $('selectNone'),
  invert: $('invert'),
  selCount: $('selCount'),
  outPath: $('outPath'),
  outHint: $('outHint'),
  preview: $('preview'),
  generate: $('generate'),
  openFolder: $('openFolder'),
  runNow: $('runNow'),
  runModal: $('runModal'),
  runText: $('runText'),
  stopRun: $('stopRun'),
  closeRun: $('closeRun'),
  modal: $('modal'),
  modalText: $('modalText'),
  closeModal: $('closeModal'),
  scanModal: $('scanModal'),
};

/** The state of the visible tab. */
function cur() {
  return state.sources[state.tab];
}

/** Natural sort key for version-like strings (dots/underscores/dashes/plus). */
function versionKey(value) {
  return String(value ?? '')
    .trim()
    .split(/[._+-]/)
    .map((part) => (/^\d+$/.test(part) ? [0, Number(part), ''] : [1, 0, part.toLowerCase()]));
}

function compareVersion(a, b) {
  const ka = versionKey(a);
  const kb = versionKey(b);
  const len = Math.max(ka.length, kb.length);
  for (let i = 0; i < len; i += 1) {
    const x = ka[i] || [1, 0, ''];
    const y = kb[i] || [1, 0, ''];
    if (x[0] !== y[0]) return x[0] - y[0];
    if (x[1] !== y[1]) return x[1] - y[1];
    if (x[2] !== y[2]) return x[2] < y[2] ? -1 : 1;
  }
  return 0;
}

function currentMode() {
  const picked = document.querySelector('input[name="mode"]:checked');
  return picked ? picked.value : 'silent';
}

/** Packages of the visible tab (pip only shows the environments that are ticked). */
function tabPackages() {
  const src = state.sources.pip;
  if (state.tab !== 'pip') return cur().packages;
  return src.packages.filter((pkg) => state.envChecked.has(pkg.env));
}

/** Rows currently visible (after filter + sort). */
function visibleRows() {
  const src = cur();
  const needle = src.filter.toLowerCase();
  let rows = tabPackages().map((pkg) => ({ pkg }));
  if (needle) {
    rows = rows.filter(
      ({ pkg }) =>
        pkg.name.toLowerCase().includes(needle) || pkg.id.toLowerCase().includes(needle),
    );
  }
  if (src.sortCol) {
    const dir = src.sortRev ? -1 : 1;
    const col = src.sortCol;
    rows.sort((a, b) => {
      if (col === 'current') return dir * compareVersion(a.pkg.current, b.pkg.current);
      if (col === 'latest') return dir * compareVersion(a.pkg.latest, b.pkg.latest);
      return dir * String(a.pkg[col] ?? '').localeCompare(String(b.pkg[col] ?? ''), 'zh-CN');
    });
  }
  return rows;
}

function renderHead() {
  const src = cur();
  const cols = COLUMNS[state.tab];
  const head = document.createElement('tr');
  const thPick = document.createElement('th');
  thPick.className = 'pick';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.id = 'checkAll';
  box.title = '全选 / 全不选';
  box.addEventListener('change', () => {
    const on = box.checked;
    visibleRows().forEach(({ pkg }) => {
      if (on) src.checked.add(pkg.key);
      else src.checked.delete(pkg.key);
    });
    render();
  });
  thPick.appendChild(box);
  head.appendChild(thPick);
  for (const [field, label] of cols) {
    const th = document.createElement('th');
    th.className = 'sortable';
    th.dataset.sort = field;
    const arrow = src.sortCol === field ? (src.sortRev ? ' ↓' : ' ↑') : '';
    th.textContent = label + arrow;
    th.addEventListener('click', () => {
      if (src.sortCol === field) src.sortRev = !src.sortRev;
      else {
        src.sortCol = field;
        src.sortRev = false;
      }
      render();
    });
    head.appendChild(th);
  }
  els.gridHead.textContent = '';
  els.gridHead.appendChild(head);
}

function renderEnvs() {
  const show = state.tab === 'pip';
  els.envRow.classList.toggle('hidden', !show);
  if (!show) return;
  renderIndexes();
  els.envList.textContent = '';
  if (!state.envs.length) {
    const span = document.createElement('span');
    span.className = 'hint';
    span.textContent = state.envNote || '未检测到 Python 环境';
    els.envList.appendChild(span);
    els.envHint.textContent = '';
    return;
  }
  for (const env of state.envs) {
    const label = document.createElement('label');
    label.className = 'inline env';
    label.title = env.executable;
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = state.envChecked.has(env.id);
    box.addEventListener('change', () => {
      if (box.checked) state.envChecked.add(env.id);
      else state.envChecked.delete(env.id);
      // packages of unchecked environments disappear from the table
      state.sources.pip.packages = state.sources.pip.packages.filter((pkg) =>
        state.envChecked.has(pkg.env),
      );
      state.sources.pip.checked = new Set(
        [...state.sources.pip.checked].filter((key) =>
          state.sources.pip.packages.some((pkg) => pkg.key === key),
        ),
      );
      render();
      scanPip();
    });
    const text = document.createElement('span');
    text.textContent = env.label;
    label.append(box, text);
    els.envList.appendChild(label);
  }
  els.envHint.textContent = `已选 ${state.envChecked.size} 个环境`;
}

function renderIndexes() {
  els.indexList.textContent = '';
  if (!state.indexes.length) {
    els.indexHint.textContent = '';
    return;
  }
  for (const index of state.indexes) {
    const label = document.createElement('label');
    label.className = 'inline env';
    label.title = index.url || 'https://pypi.org/simple/';
    const box = document.createElement('input');
    box.type = 'radio';
    box.name = 'pypiIndex';
    box.checked = state.indexId === index.id;
    box.addEventListener('change', () => {
      if (state.indexId === index.id) return;
      state.indexId = index.id;
      renderIndexes();
      // the "latest" versions depend on the index -> rescan the chosen envs
      scanPip();
    });
    const text = document.createElement('span');
    text.textContent = index.label;
    label.append(box, text);
    els.indexList.appendChild(label);
  }
  const current = state.indexes.find((i) => i.id === state.indexId);
  els.indexHint.textContent = current && current.url ? current.url : '（官方源，不加 -i）';
}

function render() {
  const src = cur();
  renderHead();
  renderEnvs();

  const rows = visibleRows();
  els.rows.textContent = '';
  for (const { pkg } of rows) {
    const tr = document.createElement('tr');
    if (src.checked.has(pkg.key)) tr.classList.add('selected');

    const tdPick = document.createElement('td');
    tdPick.className = 'pick';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = src.checked.has(pkg.key);
    box.addEventListener('change', () => {
      if (box.checked) src.checked.add(pkg.key);
      else src.checked.delete(pkg.key);
      tr.classList.toggle('selected', box.checked);
      refreshCount();
    });
    tdPick.appendChild(box);

    const cells = [];
    for (const [field] of COLUMNS[state.tab]) {
      const td = document.createElement('td');
      td.textContent = pkg[field] ?? '';
      if (field === 'current' || field === 'latest') td.className = 'num';
      if (field === 'id') td.className = 'id';
      if (field === 'detail') td.title = pkg[field] ?? '';
      cells.push(td);
    }

    // The version winget offers is already on disk (the application updates
    // itself and never updates the uninstall registry). Only a hint - the
    // package stays listed as upgradable.
    if (pkg.onDiskVersion) {
      tr.classList.add('on-disk');
      tr.title = `本机已存在版本 ${pkg.onDiskVersion}，可能已由应用自身更新`;
      const mark = document.createElement('span');
      mark.className = 'ondisk-mark';
      mark.textContent = '本机已有';
      mark.title = `安装目录中已存在 ${pkg.onDiskVersion}，升级前建议先确认`;
      cells[0].appendChild(mark);
    }

    tr.append(tdPick, ...cells);
    els.rows.appendChild(tr);
  }

  els.empty.classList.toggle('hidden', rows.length > 0);
  els.empty.textContent = state.tab === 'pip' ? '请先勾选 Python 环境' : '没有可升级的软件';
  refreshCount();
}

/** Total selection across the three tabs (they are written into one script). */
function totalChecked() {
  return TABS.reduce((sum, kind) => sum + state.sources[kind].checked.size, 0);
}

function refreshCount() {
  els.selCount.textContent = `已选 ${totalChecked()} 个`;
  const rows = visibleRows();
  const all = rows.length > 0 && rows.every(({ pkg }) => cur().checked.has(pkg.key));
  const box = document.getElementById('checkAll');
  if (box) {
    box.checked = all;
    box.indeterminate = !all && rows.some(({ pkg }) => cur().checked.has(pkg.key));
  }
  refreshRunButton();
}

/** The in-app upgrade needs a selection and must not run twice at the same time. */
function refreshRunButton() {
  els.runNow.disabled = state.runActive || totalChecked() === 0;
}

function setBusy(kind, on, message) {
  state.sources[kind].busy = on;
  const busy = cur().busy;
  els.rescan.disabled = busy;
  els.preview.disabled = busy;
  els.generate.disabled = busy;
  if (message) els.status.textContent = message;
}

/**
 * The "扫描中，请耐心等待！" window.
 *
 * A scan can take a while (winget asks its sources, npm and pip query their
 * registries) and the table stays empty meanwhile - without the hint the app
 * looks stuck. The window closes by itself when the scan is done.
 *
 * A COUNTER, not a flag: the three sources can be scanned one after the
 * other (switching a tab starts a scan), so the hint must stay up until the
 * LAST running scan is finished. It also closes on failure - a failed scan
 * must never leave the hint on the screen.
 *
 * The user may dismiss it (click / ESC) if a scan hangs; a later scan shows
 * it again.
 */
let pendingScans = 0;
let scanHintDismissed = false;

function showScanHint() {
  // a new round of scans starts - the hint may show again
  if (pendingScans === 0) scanHintDismissed = false;
  pendingScans += 1;
  if (!scanHintDismissed) els.scanModal.classList.remove('hidden');
}

function hideScanHint() {
  pendingScans = Math.max(0, pendingScans - 1);
  if (pendingScans === 0) {
    scanHintDismissed = false;
    els.scanModal.classList.add('hidden');
  }
}

function dismissScanHint() {
  scanHintDismissed = true;
  els.scanModal.classList.add('hidden');
}

function showStatus(text) {
  cur().status = text;
  els.status.textContent = text;
}

async function rescan() {
  if (cur().busy) return;
  if (state.tab === 'winget') return scanWinget();
  if (state.tab === 'npm') return scanNpm();
  return scanPythons();
}

async function scanWinget() {
  // the startup scan is triggered by switchTab() AND by the call at the end
  // of this file - without the guard winget would be queried twice
  if (state.sources.winget.busy) return;
  setBusy('winget', true, '扫描中…（winget 查询源需要几秒）');
  showScanHint();
  try {
    const result = await api.scanWinget(els.includeUnknown.checked);
    const src = state.sources.winget;
    src.packages = result.packages || [];
    src.checked = new Set();
    src.scanned = true;
    render();
    const hints = result.hints || [];
    let status = `winget ${result.version}｜发现 ${src.packages.length} 个可升级包`;
    if (hints.length) {
      const ids = hints.map((h) => h.id).join('、');
      status += `｜注意：${ids} 的新版本似乎已在本机（应用自带更新），升级前建议先确认`;
    }
    if (result.hintError) {
      // the cross-check could not run - say so instead of pretending it found nothing
      status += '｜本机版本核对未生效（读不到安装信息），无法判断是否已存在新版本';
    }
    showStatus(status);
  } catch (err) {
    state.sources.winget.packages = [];
    state.sources.winget.checked = new Set();
    render();
    showStatus(`扫描失败：${err && err.message ? err.message : err}`);
  } finally {
    setBusy('winget', false);
    hideScanHint();
  }
}

async function scanNpm() {
  if (state.sources.npm.busy) return;
  setBusy('npm', true, '扫描中…（npm outdated 查询中）');
  showScanHint();
  try {
    const result = await api.scanNpm();
    const src = state.sources.npm;
    src.packages = result.packages || [];
    src.checked = new Set();
    src.scanned = true;
    render();
    showStatus(
      result.error
        ? `npm 不可用：${result.error}`
        : `npm ${result.version}｜发现 ${src.packages.length} 个可升级的全局包`,
    );
  } catch (err) {
    state.sources.npm.packages = [];
    state.sources.npm.checked = new Set();
    render();
    showStatus(`扫描失败：${err && err.message ? err.message : err}`);
  } finally {
    setBusy('npm', false);
    hideScanHint();
  }
}

async function scanPythons() {
  if (state.sources.pip.busy) return;
  setBusy('pip', true, '检测 Python 环境中…');
  showScanHint();
  try {
    const result = await api.scanPythons();
    state.envs = result.envs || [];
    state.indexes = result.indexes || [];
    state.indexId = state.indexes.length ? state.indexes[0].id : 'default';
    state.envChecked = new Set();
    state.envNote = state.envs.length ? '' : '未检测到 Python 环境';
    state.sources.pip.packages = [];
    state.sources.pip.checked = new Set();
    state.sources.pip.scanned = true;
    render();
    showStatus(`检测到 ${state.envs.length} 个 Python 环境｜勾选后扫描过期包`);
  } catch (err) {
    showStatus(`检测失败：${err && err.message ? err.message : err}`);
  } finally {
    setBusy('pip', false);
    hideScanHint();
  }
}

async function scanPip() {
  if (!state.envChecked.size) {
    render();
    return;
  }
  if (state.sources.pip.busy) return;
  setBusy('pip', true, '扫描中…（pip 查询中）');
  showScanHint();
  try {
    const result = await api.scanPip([...state.envChecked], state.indexId);
    const src = state.sources.pip;
    src.packages = result.packages || [];
    src.checked = new Set([...src.checked].filter((key) => src.packages.some((p) => p.key === key)));
    render();
    const errors = result.errors && result.errors.length ? `｜${result.errors.join('；')}` : '';
    const indexLabel = result.index && result.index.label ? result.index.label : '';
    showStatus(
      `已选 ${state.envChecked.size} 个 Python 环境｜${indexLabel}｜发现 ${src.packages.length} 个可升级包${errors}`,
    );
  } catch (err) {
    showStatus(`扫描失败：${err && err.message ? err.message : err}`);
  } finally {
    setBusy('pip', false);
    hideScanHint();
  }
}

/** All selected package keys, grouped by source. */
function selections() {
  const out = {};
  for (const kind of TABS) out[kind] = [...state.sources[kind].checked];
  return out;
}

/** The base name the generated scripts are named after. */
function baseName() {
  return els.outPath.value.trim() || 'BatchOfUpgrade';
}

/** The three file names the sources would produce. */
function scriptNames() {
  const stem = baseName().replace(/\.bat$/i, '');
  return {
    winget: `${stem}-Winget.bat`,
    npm: `${stem}-Npm.bat`,
    pip: `${stem}-Pip.bat`,
  };
}

function updateOutHint() {
  const names = scriptNames();
  els.outHint.textContent =
    `（另存为对话框的默认名；每个来源一个脚本：${names.winget} / ${names.npm} / ${names.pip}）`;
}

/**
 * The page title (and with it the window title) carries the version of the
 * running build.
 *
 * The renderer has no node access, so it cannot read the version itself: the
 * main process hands over the finished title. Writing document.title updates
 * the title of the BrowserWindow as well.
 */
async function applyTitle() {
  try {
    const meta = await api.meta();
    if (meta && meta.title) document.title = meta.title;
  } catch {
    /* keep the static title from index.html */
  }
}

async function doPreview() {
  if (!totalChecked()) {
    els.status.textContent = '请先勾选至少一个软件';
    return;
  }
  try {
    const result = await api.preview(selections(), currentMode(), baseName());
    const text = result.scripts
      .map((s) => `=== ${s.fileName} ===\n${s.content.replace(/\r\n/g, '\n')}`)
      .join('\n');
    els.modalText.textContent = text;
    els.modal.classList.remove('hidden');
  } catch (err) {
    els.status.textContent = `无法预览：${err && err.message ? err.message : err}`;
  }
}

async function doGenerate() {
  if (!totalChecked()) {
    els.status.textContent = '请先勾选至少一个软件';
    return;
  }
  try {
    const result = await api.generate(selections(), currentMode(), baseName());
    if (result && result.canceled) {
      els.status.textContent = '已取消，未生成文件';
      return;
    }
    const scripts = result.scripts || [];
    els.status.textContent =
      `已生成 ${scripts.length} 个脚本（${result.dir}）：` +
      scripts.map((s) => `${s.fileName}(${s.count} 条)`).join('  ');
  } catch (err) {
    els.status.textContent = `生成失败：${err && err.message ? err.message : err}`;
  }
}

async function doOpenFolder() {
  try {
    await api.openFolder();
  } catch (err) {
    els.status.textContent = `无法打开：${err && err.message ? err.message : err}`;
  }
}

// --- in-app upgrade ------------------------------------------------------------
// The main process owns the execution; the renderer only shows what happens and
// can ask for a stop. Nothing is started before the user confirmed in the
// native dialog.
function appendRunLine(text) {
  state.runLines.push(text);
  els.runText.textContent = state.runLines.join('\n');
  els.runText.scrollTop = els.runText.scrollHeight;
}

/**
 * The exit code as it is shown.
 *
 * Windows reports the exit status as an unsigned 32 bit value, so a failure
 * like -1978335212 arrives as 2316632084. It is shown signed, the way the
 * package manager reported it.
 */
function exitCodeText(code) {
  if (code === null || code === undefined) return '无退出码';
  const signed = code > 2147483647 ? code - 4294967296 : code;
  return `退出码 ${signed}`;
}

function onUpgradeEvent(event) {
  if (!event || typeof event !== 'object') return;
  if (event.type === 'start') {
    appendRunLine('');
    appendRunLine(`[${event.index}/${event.total}] ${event.label}`);
    appendRunLine(`> ${event.command}`);
  } else if (event.type === 'output') {
    appendRunLine(event.text);
  } else if (event.type === 'done') {
    if (event.cancelled) {
      appendRunLine(`[CANCEL] ${event.label}：${event.error || '已取消，未执行'}`);
    } else if (event.ok) {
      appendRunLine(`[ OK ] ${event.label}`);
    } else {
      // A failed run can carry a plain language explanation (pip) next to the
      // exit code - both are worth showing.
      const why = event.error
        ? `（${event.error}；${exitCodeText(event.code)}）`
        : exitCodeText(event.code);
      appendRunLine(`[FAIL] ${event.label}：${why}`);
    }
  } else if (event.type === 'summary') {
    appendRunLine('');
    appendRunLine(
      `完成：成功 ${event.ok}，失败 ${event.failed}，取消 ${event.cancelled}，共 ${event.total}`,
    );
    state.runActive = false;
    els.stopRun.disabled = false;
    refreshRunButton();
    els.status.textContent =
      `升级结束：成功 ${event.ok}，失败 ${event.failed}，取消 ${event.cancelled}（建议重新扫描确认版本）`;
  }
}

async function doRunNow() {
  if (!totalChecked()) {
    els.status.textContent = '请先勾选至少一个软件';
    return;
  }
  els.runNow.disabled = true;
  try {
    const result = await api.startUpgrade(selections());
    if (!result || !result.started) {
      els.status.textContent = '已取消，未执行任何升级';
      refreshRunButton();
      return;
    }
    // the panel is opened BEFORE the run starts, so that not a single output
    // line can be lost
    state.runLines = [];
    els.runText.textContent = '';
    els.runModal.classList.remove('hidden');
    state.runActive = true;
    refreshRunButton();
    await api.beginUpgrade();
  } catch (err) {
    state.runActive = false;
    refreshRunButton();
    // the main process may still hold a confirmed run - release it, otherwise
    // the next attempt would be refused
    try {
      await api.cancelUpgrade();
    } catch {
      /* nothing to release */
    }
    els.status.textContent = `无法启动升级：${err && err.message ? err.message : err}`;
  }
}

async function doStopRun() {
  els.stopRun.disabled = true;
  try {
    await api.cancelUpgrade();
    appendRunLine('— 已请求停止 —');
  } catch (err) {
    els.status.textContent = `无法停止：${err && err.message ? err.message : err}`;
  }
}

/**
 * The updater talks to the user through a native dialog; the settings panel
 * only shows what is going on (a state, never a wall of text).
 *
 * The update lives behind the 「设置」button on purpose: it has nothing to do
 * with the upgrade flow, and next to the scan status it looked like a part of
 * it. When a new version is waiting, the settings button says so - otherwise
 * the state would only be visible while the panel is open.
 */
function onUpdateStatus(status) {
  if (!status || typeof status !== 'object') return;
  const state = status.state;
  const version = status.version ? ` ${status.version}` : '';
  const text = {
    checking: '正在检查更新…',
    available: `可更新到${version}`,
    downloading: '正在下载更新…',
    ready: `新版本${version}已就绪，重启后生效`,
    restarting: '正在重启…',
    'up-to-date': '',
    idle: '',
    error: `更新失败：${status.message || ''}`,
  }[state];
  if (text) {
    els.updateStatus.textContent = text;
    els.updateStatus.classList.remove('hidden');
  } else {
    els.updateStatus.textContent = '';
    els.updateStatus.classList.add('hidden');
  }
  const waiting = state === 'available' || state === 'downloading' || state === 'ready';
  els.openSettings.classList.toggle('has-update', waiting);
}

/** Open the settings panel. */
function openSettings() {
  els.settingsModal.classList.remove('hidden');
  els.checkUpdate.focus();
}

/** Close the settings panel. */
function closeSettings() {
  els.settingsModal.classList.add('hidden');
}

function switchTab(kind) {
  state.tab = kind;
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.tab === kind);
  });
  // "--include-unknown" only exists for winget.
  els.includeUnknown.disabled = kind !== 'winget';
  els.filter.value = cur().filter;
  els.status.textContent = cur().status;
  render();
  // a tab that was never scanned scans itself the first time it is opened
  if (!cur().scanned) rescan();
}

// --- wiring -------------------------------------------------------------------
// Only the tabs that name a source switch the view - the 「设置」button lives
// in the same row but opens a panel.
document.querySelectorAll('.tab[data-tab]').forEach((tab) => {
  tab.addEventListener('click', () => switchTab(tab.dataset.tab));
});
els.rescan.addEventListener('click', rescan);
els.includeUnknown.addEventListener('change', rescan);
els.filter.addEventListener('input', () => {
  cur().filter = els.filter.value;
  render();
});
els.clearFilter.addEventListener('click', () => {
  els.filter.value = '';
  cur().filter = '';
  render();
});
els.selectAll.addEventListener('click', () => {
  visibleRows().forEach(({ pkg }) => cur().checked.add(pkg.key));
  render();
});
els.selectNone.addEventListener('click', () => {
  cur().checked = new Set();
  render();
});
els.invert.addEventListener('click', () => {
  visibleRows().forEach(({ pkg }) => {
    if (cur().checked.has(pkg.key)) cur().checked.delete(pkg.key);
    else cur().checked.add(pkg.key);
  });
  render();
});
els.preview.addEventListener('click', doPreview);
els.generate.addEventListener('click', doGenerate);
els.outPath.addEventListener('input', updateOutHint);
els.openFolder.addEventListener('click', doOpenFolder);
els.runNow.addEventListener('click', doRunNow);
els.stopRun.addEventListener('click', doStopRun);
els.closeRun.addEventListener('click', () => els.runModal.classList.add('hidden'));
els.runModal.addEventListener('click', (event) => {
  if (event.target === els.runModal) els.runModal.classList.add('hidden');
});
els.closeModal.addEventListener('click', () => els.modal.classList.add('hidden'));
els.modal.addEventListener('click', (event) => {
  if (event.target === els.modal) els.modal.classList.add('hidden');
});
// The scan hint closes by itself - but the user may dismiss it if a scan
// seems to hang, so nobody gets trapped behind it.
els.scanModal.addEventListener('click', (event) => {
  if (event.target === els.scanModal) dismissScanHint();
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  els.modal.classList.add('hidden');
  els.runModal.classList.add('hidden');
  closeSettings();
  dismissScanHint();
});
// the main process streams the progress of a running upgrade
api.onUpgradeEvent(onUpgradeEvent);
// ... and the state of the updater
api.onUpdateStatus(onUpdateStatus);
els.openSettings.addEventListener('click', openSettings);
els.closeSettings.addEventListener('click', closeSettings);
els.settingsModal.addEventListener('click', (event) => {
  if (event.target === els.settingsModal) closeSettings();
});
els.checkUpdate.addEventListener('click', () => {
  api.checkUpdate();
});

switchTab('winget');
updateOutHint();
applyTitle();
scanWinget();
