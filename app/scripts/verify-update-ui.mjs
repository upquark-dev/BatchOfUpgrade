/**
 * The updater in the REAL packaged build.
 *
 * The judge scripts/verify-update.mjs proves the updater logic. This one
 * proves the part a user sees: the green build really finds its helper, the
 * background check really runs, the native dialog really appears and the
 * 「检查更新」button really works.
 *
 * It runs against a LOCAL server (the environment variable
 * BATCHOFUPGRADE_UPDATE_URL), never against GitHub, and it always answers the
 * dialog with 「稍后」 - nothing is ever downloaded and nothing is replaced.
 *
 * Run from the project root:  cd app; npm run package; npm run verify:update-ui
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const EXE = path.join(ROOT, 'dist', 'BatchOfUpgrade', 'BatchOfUpgrade.exe');
const WORK = path.join(ROOT, 'tmp', 'verify-update-ui');
const CDP_PORT = 9264;

const problems = [];
const fail = (m) => {
  problems.push(m);
  console.log(`FAIL: ${m}`);
};
const ok = (m) => console.log(`OK: ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!fs.existsSync(EXE)) {
  console.error(`the packaged build is missing: ${EXE}`);
  console.error('build it first:  cd app; npm run package');
  process.exit(2);
}

fs.rmSync(WORK, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });

// a package that is never downloaded - the dialog is always dismissed
const pkgDir = path.join(WORK, 'pkg', 'BatchOfUpgrade');
fs.mkdirSync(pkgDir, { recursive: true });
fs.writeFileSync(path.join(pkgDir, 'new-file.txt'), 'this is the new version\n');
const pkgZip = path.join(WORK, 'pkg.zip');
const zipped = spawnSync(
  'tar',
  ['-a', '-c', '-f', pkgZip, '-C', path.join(WORK, 'pkg'), 'BatchOfUpgrade'],
  { encoding: 'utf8' },
);
if (zipped.status !== 0) {
  console.error(`cannot build the test package: ${zipped.stderr}`);
  process.exit(1);
}

const MANIFEST = {
  version: '9.9.9',
  url: 'http://127.0.0.1:1/pkg.zip',
  sha256: '0'.repeat(64),
  size: 1234,
  notes: 'A test update.',
  publishedAt: new Date().toISOString(),
};

const server = http.createServer((req, res) => {
  // the app asks for the manifest with a cache buster - the path is what
  // matters here
  const requestPath = new URL(req.url, `http://127.0.0.1:${server.address().port}`).pathname;
  if (requestPath === '/update.json') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(MANIFEST));
    return;
  }
  res.writeHead(404);
  res.end('not found');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const manifestUrl = `http://127.0.0.1:${port}/update.json`;
console.log(`local manifest on ${manifestUrl}`);

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
env.BATCHOFUPGRADE_UPDATE_URL = manifestUrl;

// An own user data folder: the app must not read (or write) the settings of
// the real installation - a language chosen there would leak into the result.
const USER_DATA = path.join(ROOT, 'tmp', 'verify-update-ui-appdata');

const app = spawn(
  EXE,
  [`--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${USER_DATA}`],
  {
    cwd: path.dirname(EXE),
    env,
    stdio: 'ignore',
  },
);

/** The renderer page of the running app. */
async function page() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      const p = list.find((t) => t.type === 'page' && String(t.url).includes('index.html'));
      if (p) return p;
    } catch {
      /* not up yet */
    }
    await sleep(1000);
  }
  throw new Error('no renderer page');
}

/** Click the button of the native dialog - the update is always declined. */
function dismissDialog(buttonText) {
  const out = path.join(WORK, 'dialog.txt');
  const res = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      path.join(HERE, 'dialog_confirm.ps1'),
      '-ButtonText',
      buttonText,
      '-Out',
      out,
    ],
    { encoding: 'utf8' },
  );
  return (res.stdout || '').trim();
}

try {
  const target = await page();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg.result);
      pending.delete(msg.id);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const mid = ++id;
      pending.set(mid, resolve);
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true });
    return r?.result?.value;
  };
  const statusText = () =>
    evaluate(
      `(() => { const e = document.getElementById('updateStatus'); return e ? (e.classList.contains('hidden') ? '' : e.textContent) : ''; })()`,
    );

  await send('Runtime.enable');

  // --- the settings button -----------------------------------------------------
  // The update must NOT sit in the scan status bar any more - it belongs
  // behind the 「设置」button at the far right of the tab row.
  const layout = await evaluate(`(() => {
    const bar = document.querySelector('.tabbar');
    const settings = document.getElementById('openSettings');
    const barChildren = bar ? [...bar.children] : [];
    const last = barChildren[barChildren.length - 1];
    const check = document.getElementById('checkUpdate');
    return {
      inTabBar: !!(settings && bar && bar.contains(settings)),
      isLast: last === settings,
      label: settings ? settings.textContent.trim() : '',
      checkInBar: !!(check && bar && bar.contains(check)),
      checkInSettings: !!(check && document.getElementById('settingsModal')
        && document.getElementById('settingsModal').contains(check)),
      checkInTopbar: !!(check && document.querySelector('.topbar')
        && document.querySelector('.topbar').contains(check)),
    };
  })()`);
  if (layout.inTabBar && layout.isLast) ok(`the 「设置」button is the last one in the tab row`);
  else fail(`the 「设置」button is not at the far right of the tab row: ${JSON.stringify(layout)}`);
  if (layout.label === '设置') ok('the button is called 「设置」');
  else fail(`the button is called "${layout.label}"`);
  if (!layout.checkInTopbar && !layout.checkInBar) {
    ok('the update button is not in the scan status bar any more');
  } else {
    fail('the update button still sits next to the scan status');
  }
  if (layout.checkInSettings) ok('the update button lives in the settings panel');
  else fail('the update button is not in the settings panel');

  // --- the background check at startup ----------------------------------------
  let text = '';
  for (let i = 0; i < 40; i += 1) {
    text = (await statusText()) || '';
    if (text.includes('可更新到')) break;
    await sleep(1000);
  }
  if (text.includes('可更新到')) ok(`the background check found the new version: ${text}`);
  else fail(`the background check did not report the new version (status: "${text}")`);

  // the settings button has to show that something is waiting
  const marked = await evaluate(
    `document.getElementById('openSettings').classList.contains('has-update')`,
  );
  if (marked) ok('the settings button marks that an update is waiting');
  else fail('the settings button does not show that an update is waiting');

  const dismissed = dismissDialog('稍后');
  if (dismissed.includes('CLICKED')) ok('the native dialog appeared and was dismissed');
  else fail(`the native dialog did not appear: ${dismissed}`);

  for (let i = 0; i < 20; i += 1) {
    text = (await statusText()) || '';
    if (!text) break;
    await sleep(500);
  }
  if (!text) ok('the status line is clean again after the update was declined');
  else fail(`the status line still shows something: ${text}`);

  // --- the settings panel ------------------------------------------------------
  await evaluate(`document.getElementById('openSettings').click()`);
  await sleep(400);
  const opened = await evaluate(
    `!document.getElementById('settingsModal').classList.contains('hidden')`,
  );
  if (opened) ok('the settings panel opens');
  else fail('the settings panel did not open');

  // --- the 「检查更新」button ---------------------------------------------------
  const hasButton = await evaluate(
    `(() => { const b = document.getElementById('checkUpdate'); return !!b && b.textContent.trim(); })()`,
  );
  if (hasButton) ok(`the 「检查更新」button is there: ${hasButton}`);
  else fail('the 「检查更新」button is missing');

  await evaluate(`document.getElementById('checkUpdate').click()`);
  for (let i = 0; i < 30; i += 1) {
    text = (await statusText()) || '';
    if (text.includes('可更新到')) break;
    await sleep(1000);
  }
  if (text.includes('可更新到')) ok('the button starts a check of its own');
  else fail(`the button did not start a check (status: "${text}")`);

  const dismissed2 = dismissDialog('稍后');
  if (dismissed2.includes('CLICKED')) ok('the dialog of the manual check was dismissed');
  else fail(`the dialog of the manual check did not appear: ${dismissed2}`);

  // --- nothing was downloaded --------------------------------------------------
  const workFiles = fs.readdirSync(WORK);
  if (workFiles.includes('pkg.zip') && !workFiles.some((f) => f.endsWith('.part'))) {
    ok('nothing was downloaded (the update was declined)');
  } else {
    fail(`unexpected files in the work folder: ${workFiles.join(', ')}`);
  }
} finally {
  server.close();
  try {
    app.kill();
  } catch {
    /* already gone */
  }
}

if (problems.length) {
  console.log(`\nUPDATE UI VERIFY FAILED (${problems.length} problem(s))`);
  process.exit(1);
}
console.log('\nUPDATE UI VERIFY OK');
