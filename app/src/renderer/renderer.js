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
 *
 * THE WORDS LIVE IN THE MAIN PROCESS: the renderer has no node access and may
 * not fetch anything (the CSP forbids it), so the dictionary of the chosen
 * language arrives over IPC (see i18n.ts). Every text on the screen is looked
 * up in that dictionary - the Chinese strings that are still in index.html are
 * only the fallback for the moment before the dictionary arrives.
 */
const api = window.upgradeApi;

const TABS = ['winget', 'npm', 'pip'];

/**
 * The dictionary of the chosen language.
 *
 * `lang` is the language, `strings` the words (key -> text). Both come from
 * the main process, which owns the one and only dictionary.
 */
const I18N = { lang: 'zh', strings: {} };

/** The text of one message in the chosen language. */
function t(key, params) {
  const text = I18N.strings[key];
  if (typeof text !== 'string') return key;
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole,
  );
}

/** The columns of every source: [field, dictionary key of the title]. */
const COLUMNS = {
  winget: [
    ['name', 'col.name'],
    ['current', 'col.current'],
    ['latest', 'col.latest'],
    ['detail', 'col.source'],
    ['id', 'col.id'],
  ],
  npm: [
    ['name', 'col.package'],
    ['current', 'col.current'],
    ['latest', 'col.latest'],
    ['detail', 'col.scope'],
  ],
  pip: [
    ['name', 'col.package'],
    ['current', 'col.current'],
    ['latest', 'col.latest'],
    ['detail', 'col.env'],
  ],
};

/**
 * The values of the "detail" column that are words of the app and not data.
 *
 * Everything else in that column is a proper name (the winget source, the
 * Python environment) and stays as it is.
 */
const DETAIL_KEYS = { global: 'scope.global' };

const state = {
  tab: 'winget',
  sources: {
    winget: newSource(),
    npm: newSource(),
    pip: newSource(),
  },
  envs: [],
  envChecked: new Set(),
  indexes: [],
  indexId: 'default',
  /** An in-app upgrade is running. */
  runActive: false,
  /** The lines of the upgrade log panel. */
  runLines: [],
  /** The last state the updater reported (re-rendered on a language change). */
  updateStatus: null,
};

function newSource() {
  return {
    packages: [],
    checked: new Set(),
    filter: '',
    sortCol: '',
    sortRev: false,
    /**
     * The status line of this source - SEGMENTS, not a finished string.
     *
     * The segments are looked up when they are shown, so switching the
     * language rewrites the status line in the new language instead of
     * leaving the old one on the screen.
     */
    status: [{ key: 'status.preparing' }],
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
  langChoice: [...document.querySelectorAll('input[name="lang"]')],
};

/** The state of the visible tab. */
function cur() {
  return state.sources[state.tab];
}

/** The status line of a source, in the chosen language. */
function statusText(src) {
  return src.status.map((seg) => t(seg.key, seg.params)).join(t('status.separator'));
}

/** Set the status line of one source (and show it when it is the visible one). */
function setStatus(kind, segments) {
  const src = state.sources[kind];
  src.status = segments;
  if (kind === state.tab) els.status.textContent = statusText(src);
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

/** The text of a table cell (the "detail" column may carry a word of the app). */
function cellText(pkg, field) {
  const value = pkg[field] ?? '';
  if (field !== 'detail') return value;
  const key = DETAIL_KEYS[value];
  return key ? t(key) : value;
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
  box.title = t('col.checkAll');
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
  for (const [field, labelKey] of cols) {
    const th = document.createElement('th');
    th.className = 'sortable';
    th.dataset.sort = field;
    const arrow = src.sortCol === field ? (src.sortRev ? ' ↓' : ' ↑') : '';
    th.textContent = t(labelKey) + arrow;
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
    span.textContent = t('env.none');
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
  els.envHint.textContent = t('env.selected', { count: state.envChecked.size });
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
    text.textContent = t(index.labelKey);
    label.append(box, text);
    els.indexList.appendChild(label);
  }
  const current = state.indexes.find((i) => i.id === state.indexId);
  els.indexHint.textContent = current && current.url ? current.url : t('index.official');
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
      td.textContent = cellText(pkg, field);
      if (field === 'current' || field === 'latest') td.className = 'num';
      if (field === 'id') td.className = 'id';
      if (field === 'detail') td.title = cellText(pkg, field);
      cells.push(td);
    }

    // The version winget offers is already on disk (the application updates
    // itself and never updates the uninstall registry). Only a hint - the
    // package stays listed as upgradable.
    if (pkg.onDiskVersion) {
      tr.classList.add('on-disk');
      tr.title = t('row.onDiskTitle', { version: pkg.onDiskVersion });
      const mark = document.createElement('span');
      mark.className = 'ondisk-mark';
      mark.textContent = t('row.onDiskBadge');
      mark.title = t('row.onDiskBadgeTitle', { version: pkg.onDiskVersion });
      cells[0].appendChild(mark);
    }

    tr.append(tdPick, ...cells);
    els.rows.appendChild(tr);
  }

  els.empty.classList.toggle('hidden', rows.length > 0);
  els.empty.textContent = state.tab === 'pip' ? t('empty.selectEnv') : t('empty.none');
  refreshCount();
}

/** Total selection across the three tabs (they are written into one script). */
function totalChecked() {
  return TABS.reduce((sum, kind) => sum + state.sources[kind].checked.size, 0);
}

function refreshCount() {
  els.selCount.textContent = t('sel.count', { count: totalChecked() });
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

function setBusy(kind, on, key, params) {
  state.sources[kind].busy = on;
  const busy = cur().busy;
  els.rescan.disabled = busy;
  els.preview.disabled = busy;
  els.generate.disabled = busy;
  if (key) setStatus(kind, [{ key, params: params || {} }]);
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
 * The user may dismiss it (click / ESC) if a scan hangs; a later scan shows it
 * again.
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
  setBusy('winget', true, 'status.scanningWinget');
  showScanHint();
  try {
    const result = await api.scanWinget(els.includeUnknown.checked);
    const src = state.sources.winget;
    src.packages = result.packages || [];
    src.checked = new Set();
    src.scanned = true;
    render();
    const hints = result.hints || [];
    const segments = [
      { key: 'status.wingetFound', params: { version: result.version, count: src.packages.length } },
    ];
    if (hints.length) {
      const ids = hints.map((h) => h.id).join('、');
      segments.push({ key: 'status.wingetOnDisk', params: { ids } });
    }
    if (result.hintError) {
      // the cross-check could not run - say so instead of pretending it found nothing
      segments.push({ key: 'status.hintFailed' });
    }
    setStatus('winget', segments);
  } catch (err) {
    state.sources.winget.packages = [];
    state.sources.winget.checked = new Set();
    render();
    setStatus('winget', [{ key: 'status.scanFailed', params: { error: errText(err) } }]);
  } finally {
    setBusy('winget', false);
    hideScanHint();
  }
}

async function scanNpm() {
  if (state.sources.npm.busy) return;
  setBusy('npm', true, 'status.scanningNpm');
  showScanHint();
  try {
    const result = await api.scanNpm();
    const src = state.sources.npm;
    src.packages = result.packages || [];
    src.checked = new Set();
    src.scanned = true;
    render();
    if (result.error) {
      setStatus('npm', [{ key: 'status.npmUnavailable', params: { error: result.error } }]);
    } else {
      setStatus('npm', [
        { key: 'status.npmFound', params: { version: result.version, count: src.packages.length } },
      ]);
    }
  } catch (err) {
    state.sources.npm.packages = [];
    state.sources.npm.checked = new Set();
    render();
    setStatus('npm', [{ key: 'status.scanFailed', params: { error: errText(err) } }]);
  } finally {
    setBusy('npm', false);
    hideScanHint();
  }
}

async function scanPythons() {
  if (state.sources.pip.busy) return;
  setBusy('pip', true, 'status.detectingEnvs');
  showScanHint();
  try {
    const result = await api.scanPythons();
    state.envs = result.envs || [];
    state.indexes = result.indexes || [];
    state.indexId = state.indexes.length ? state.indexes[0].id : 'default';
    state.envChecked = new Set();
    state.sources.pip.packages = [];
    state.sources.pip.checked = new Set();
    state.sources.pip.scanned = true;
    render();
    setStatus('pip', [
      { key: 'status.envFound', params: { count: state.envs.length } },
    ]);
  } catch (err) {
    setStatus('pip', [{ key: 'status.detectFailed', params: { error: errText(err) } }]);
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
  setBusy('pip', true, 'status.scanningPip');
  showScanHint();
  try {
    const result = await api.scanPip([...state.envChecked], state.indexId);
    const src = state.sources.pip;
    src.packages = result.packages || [];
    src.checked = new Set([...src.checked].filter((key) => src.packages.some((p) => p.key === key)));
    render();
    const indexLabel = result.index && result.index.labelKey ? t(result.index.labelKey) : '';
    setStatus('pip', [
      {
        key: 'status.pipFound',
        params: {
          envs: state.envChecked.size,
          index: indexLabel,
          count: src.packages.length,
        },
      },
    ]);
    if (result.errors && result.errors.length) {
      // the raw errors of the environments are shown as they are - they are
      // already in the language of the app
      setStatus('pip', [
        {
          key: 'status.pipFound',
          params: {
            envs: state.envChecked.size,
            index: indexLabel,
            count: src.packages.length,
          },
        },
        { key: 'status.pipErrors', params: { errors: result.errors.join('; ') } },
      ]);
    }
  } catch (err) {
    setStatus('pip', [{ key: 'status.scanFailed', params: { error: errText(err) } }]);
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
  els.outHint.textContent = t('out.hint', {
    names: `${names.winget} / ${names.npm} / ${names.pip}`,
  });
}

/** The text of an error that came over IPC. */
function errText(err) {
  return err && err.message ? err.message : String(err);
}

async function doPreview() {
  if (!totalChecked()) {
    els.status.textContent = t('status.needSelection');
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
    els.status.textContent = t('status.previewFailed', { error: errText(err) });
  }
}

async function doGenerate() {
  if (!totalChecked()) {
    els.status.textContent = t('status.needSelection');
    return;
  }
  try {
    const result = await api.generate(selections(), currentMode(), baseName());
    if (result && result.canceled) {
      els.status.textContent = t('status.canceledNoFile');
      return;
    }
    const scripts = result.scripts || [];
    const list = scripts
      .map((s) => `${s.fileName}(${t('count.items', { count: s.count })})`)
      .join('  ');
    els.status.textContent = t('status.generated', {
      count: scripts.length,
      dir: result.dir,
      list,
    });
  } catch (err) {
    els.status.textContent = t('status.generateFailed', { error: errText(err) });
  }
}

async function doOpenFolder() {
  try {
    await api.openFolder();
  } catch (err) {
    els.status.textContent = t('status.openFailed', { error: errText(err) });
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
  if (code === null || code === undefined) return t('run.noExitCode');
  const signed = code > 2147483647 ? code - 4294967296 : code;
  return t('run.exitCode', { code: signed });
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
      appendRunLine(`[CANCEL] ${event.label}：${event.error || t('run.canceledNotExecuted')}`);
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
      t('run.summary', {
        ok: event.ok,
        failed: event.failed,
        cancelled: event.cancelled,
        total: event.total,
      }),
    );
    state.runActive = false;
    els.stopRun.disabled = false;
    refreshRunButton();
    els.status.textContent = t('status.runDone', {
      ok: event.ok,
      failed: event.failed,
      cancelled: event.cancelled,
    });
  }
}

async function doRunNow() {
  if (!totalChecked()) {
    els.status.textContent = t('status.needSelection');
    return;
  }
  els.runNow.disabled = true;
  try {
    const result = await api.startUpgrade(selections());
    if (!result || !result.started) {
      els.status.textContent = t('status.runCanceled');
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
    els.status.textContent = t('status.runStartFailed', { error: errText(err) });
  }
}

async function doStopRun() {
  els.stopRun.disabled = true;
  try {
    await api.cancelUpgrade();
    appendRunLine(t('run.stopRequested'));
  } catch (err) {
    els.status.textContent = t('status.stopFailed', { error: errText(err) });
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
  state.updateStatus = status;
  const version = status.version ? ` ${status.version}` : '';
  const text = {
    checking: t('update.checking'),
    available: t('update.available', { version }),
    downloading: t('update.downloading'),
    ready: t('update.ready', { version }),
    restarting: t('update.restarting'),
    'up-to-date': '',
    idle: '',
    error: t('update.failed', { message: status.message || '' }),
  }[status.state];
  if (text) {
    els.updateStatus.textContent = text;
    els.updateStatus.classList.remove('hidden');
  } else {
    els.updateStatus.textContent = '';
    els.updateStatus.classList.add('hidden');
  }
  const waiting =
    status.state === 'available' || status.state === 'downloading' || status.state === 'ready';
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

// --- the language -----------------------------------------------------------------
/**
 * The words of the static texts (index.html).
 *
 * Every element that carries a data-i18n attribute gets the text of that key.
 * The Chinese text in the HTML is only the fallback for the moment before the
 * dictionary arrives.
 */
function applyStaticI18n() {
  if (!Object.keys(I18N.strings).length) return;
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });
  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.title = t(el.dataset.i18nTitle);
  });
}

/** Mark the language of the settings panel. */
function applyLangChoice() {
  els.langChoice.forEach((box) => {
    box.checked = box.value === I18N.lang;
  });
}

/**
 * Take over a dictionary that came from the main process.
 *
 * Everything that is on the screen is rebuilt in the new language: the static
 * texts, the table, the status line and the state of the updater.
 */
function applyLang(result) {
  if (!result) return;
  if (result.lang) I18N.lang = result.lang;
  if (result.strings) I18N.strings = result.strings;
  document.documentElement.lang = I18N.lang === 'en' ? 'en' : 'zh-CN';
  applyStaticI18n();
  applyLangChoice();
  render();
  updateOutHint();
  els.status.textContent = statusText(cur());
  if (state.updateStatus) onUpdateStatus(state.updateStatus);
  if (result.title) document.title = result.title;
}

/** The user picked another language in the settings panel. */
async function chooseLang(lang) {
  try {
    const result = await api.setLang(lang);
    applyLang(result);
  } catch (err) {
    els.status.textContent = t('status.languageFailed', { error: errText(err) });
  }
}

function switchTab(kind) {
  state.tab = kind;
  document.querySelectorAll('.tab[data-tab]').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.tab === kind);
  });
  // "--include-unknown" only exists for winget.
  els.includeUnknown.disabled = kind !== 'winget';
  els.filter.value = cur().filter;
  els.status.textContent = statusText(cur());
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
// the language of the interface
els.langChoice.forEach((box) => {
  box.addEventListener('change', () => {
    if (!box.checked) return;
    void chooseLang(box.value);
  });
});

/**
 * The start.
 *
 * The dictionary comes first: every text on the screen is looked up in it, so
 * the window must not be built before the words are there.
 */
async function boot() {
  try {
    const meta = await api.meta();
    if (meta && meta.title) document.title = meta.title;
    if (meta && meta.lang) I18N.lang = meta.lang;
    if (meta && meta.strings) I18N.strings = meta.strings;
  } catch {
    /* keep the static texts of index.html */
  }
  applyStaticI18n();
  applyLangChoice();
  switchTab('winget');
  updateOutHint();
  scanWinget();
}

void boot();
