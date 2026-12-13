/**
 * The interface language in the REAL packaged build.
 *
 * The judge scripts/verify-lang.mjs proves the language in the running app:
 *   1. the app starts in Chinese (the default);
 *   2. the settings panel offers 中文 / English;
 *   3. picking English really rewrites the whole window - the tab row, the
 *      buttons, the table headers, the status line and the window title;
 *   4. the choice is written into the settings file of the user data folder;
 *   5. a restart keeps the language (the choice survived);
 *   6. switching back to Chinese works the same way.
 *
 * The judge runs against an ISOLATED user data folder (--user-data-dir), so
 * the language of the machine it runs on never leaks into the result - and the
 * judge never touches the settings of the real installation.
 *
 * Run from the project root:  cd app; npm run package; npm run verify:lang
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const EXE = path.join(ROOT, 'dist', 'BatchOfUpgrade', 'BatchOfUpgrade.exe');
const WORK = path.join(ROOT, 'tmp', 'verify-lang');
/** The app keeps its settings here - an own folder, never the real one. */
const USER_DATA = path.join(WORK, 'userdata');
const CDP_PORT = 9265;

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
fs.mkdirSync(USER_DATA, { recursive: true });

/** The host injects ELECTRON_RUN_AS_NODE=1, which turns the exe into plain node. */
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

/** Start the app and wait for its renderer. */
async function launch(port) {
  const child = spawn(
    EXE,
    [`--remote-debugging-port=${port}`, `--user-data-dir=${USER_DATA}`],
    {
      cwd: path.dirname(EXE),
      env,
      stdio: 'ignore',
    },
  );

  let target = null;
  for (let i = 0; i < 60; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find((t) => t.type === 'page' && String(t.url).includes('index.html'));
      if (target) break;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  if (!target) {
    child.kill();
    throw new Error('no renderer page');
  }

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
  await send('Runtime.enable');
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true });
    return r?.result?.value;
  };

  // The page exists before renderer.js has run - wait for the table, then the
  // renderer is really alive and its listeners are wired.
  for (let i = 0; i < 80; i += 1) {
    const ready = await evaluate(`document.querySelectorAll('#gridHead th').length > 0`);
    if (ready) break;
    await sleep(250);
  }
  return { child, evaluate, close: () => ws.close() };
}

/** Kill every leftover process of the app (the judge starts it several times). */
function killAll() {
  spawnSync('powershell.exe', [
    '-NoProfile',
    '-Command',
    "Get-Process -Name 'BatchOfUpgrade' -ErrorAction SilentlyContinue | Stop-Process -Force",
  ]);
}

/**
 * The texts of the window that must follow the language.
 *
 * The language names in the settings panel ("中文" / "English") are written in
 * their own language on purpose - they are the names of the languages, not a
 * text of the app. Everything else must follow the chosen language.
 */
const SNAPSHOT = `(() => ({
  settings: (document.getElementById('openSettings') || {}).textContent || '',
  rescan: (document.getElementById('rescan') || {}).textContent || '',
  generate: (document.getElementById('generate') || {}).textContent || '',
  filter: (document.querySelector('.filterbar label') || {}).textContent || '',
  head: [...document.querySelectorAll('#gridHead th')].map((th) => th.textContent.trim()).join('|'),
  status: (document.getElementById('status') || {}).textContent || '',
  title: document.title,
  lang: (document.querySelector('input[name="lang"]:checked') || {}).value || '',
  chinese: (() => {
    const clone = document.body.cloneNode(true);
    clone.querySelectorAll('input[name="lang"]').forEach((box) => {
      const label = box.closest('label');
      if (label) label.remove();
    });
    return /[\\u3400-\\u9fff]/.test(clone.textContent || '');
  })(),
}))()`;

/** The settings file of the isolated user data folder. */
function findSettingsFile() {
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 4) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (entry.name === 'settings.json') found.push(full);
    }
  };
  walk(USER_DATA, 0);
  return found[0] || null;
}

/** Switch the language and wait until the window followed. */
async function switchTo(app, lang, expect) {
  await app.evaluate(`document.getElementById('openSettings').click()`);
  await sleep(300);
  await app.evaluate(
    `document.querySelector('input[name="lang"][value="${lang}"]').click()`,
  );
  for (let i = 0; i < 30; i += 1) {
    const snap = await app.evaluate(SNAPSHOT);
    if (snap.settings.trim() === expect) return snap;
    await sleep(200);
  }
  return app.evaluate(SNAPSHOT);
}

let app = null;
try {
  // --- 1. the app starts in Chinese -------------------------------------------
  app = await launch(CDP_PORT);
  let snap = await app.evaluate(SNAPSHOT);
  if (snap.settings.trim() === '设置') ok('the app starts in Chinese');
  else fail(`the app does not start in Chinese: ${JSON.stringify(snap)}`);
  if (snap.chinese) ok('the window shows Chinese');
  else fail('the window shows no Chinese at all');

  // --- 2. the settings panel offers the two languages ---------------------------
  await app.evaluate(`document.getElementById('openSettings').click()`);
  await sleep(400);
  const choices = await app.evaluate(`(() => {
    const boxes = [...document.querySelectorAll('input[name="lang"]')];
    return {
      count: boxes.length,
      values: boxes.map((b) => b.value),
      labels: boxes.map((b) => b.parentElement.textContent.trim()),
      visible: !document.getElementById('settingsModal').classList.contains('hidden'),
    };
  })()`);
  if (choices.visible) ok('the settings panel opens');
  else fail('the settings panel did not open');
  if (choices.count === 2 && choices.values.join(',') === 'zh,en') {
    ok(`the language option offers both languages: ${choices.labels.join(' / ')}`);
  } else {
    fail(`the language option is wrong: ${JSON.stringify(choices)}`);
  }

  // --- 3. switching to English rewrites the whole window -----------------------
  snap = await switchTo(app, 'en', 'Settings');
  if (snap.settings.trim() === 'Settings') {
    ok('the tab row, the buttons and the table follow the language');
    if (!snap.chinese) ok('no Chinese is left on the screen');
    else fail(`Chinese is still on the screen: ${snap.status}`);
    if (snap.rescan.trim() === 'Rescan') ok('the buttons are in English');
    else fail(`the buttons are not in English: "${snap.rescan}"`);
    if (snap.filter.trim() === 'Filter') ok('the filter bar is in English');
    else fail(`the filter bar is not in English: "${snap.filter}"`);
    if (snap.head.includes('Name')) ok(`the table headers are in English: ${snap.head}`);
    else fail(`the table headers are not in English: ${snap.head}`);
    if (snap.title.includes('Upgrade Script Generator')) {
      ok(`the window title is in English: ${snap.title}`);
    } else {
      fail(`the window title is not in English: ${snap.title}`);
    }
    if (snap.lang === 'en') ok('the language option shows English as chosen');
    else fail(`the language option shows "${snap.lang}"`);
  } else {
    fail(`the window did not switch to English: ${JSON.stringify(snap)}`);
  }

  // --- 4. the choice was written into the settings file -------------------------
  await sleep(500);
  const settingsFile = findSettingsFile();
  if (!settingsFile) {
    fail('no settings file was written into the user data folder');
  } else {
    const raw = fs.readFileSync(settingsFile, 'utf8');
    if (/"lang"\s*:\s*"en"/.test(raw)) ok(`the language was saved: ${settingsFile}`);
    else fail(`the settings file does not carry the language: ${raw}`);
  }

  // --- 5. a restart keeps the language ------------------------------------------
  app.close();
  app.child.kill();
  killAll();
  await sleep(3000);
  app = await launch(CDP_PORT + 1);
  snap = await app.evaluate(SNAPSHOT);
  if (snap.settings.trim() === 'Settings') {
    ok('the language survived the restart');
  } else {
    fail(`the language did not survive the restart: ${JSON.stringify(snap)}`);
  }

  // --- 6. switching back to Chinese ---------------------------------------------
  snap = await switchTo(app, 'zh', '设置');
  if (snap.settings.trim() === '设置') ok('switching back to Chinese works');
  else fail(`the window did not switch back to Chinese: ${JSON.stringify(snap)}`);
  await sleep(500);
  const settingsFile2 = findSettingsFile();
  if (settingsFile2 && /"lang"\s*:\s*"zh"/.test(fs.readFileSync(settingsFile2, 'utf8'))) {
    ok('the new language was saved');
  } else {
    fail('the new language was not saved');
  }
} catch (err) {
  fail(`the verification crashed: ${err && err.message ? err.message : err}`);
} finally {
  if (app) {
    try {
      app.close();
      app.child.kill();
    } catch {
      /* already gone */
    }
  }
  killAll();
}

if (problems.length) {
  console.log(`\nLANG VERIFY FAILED (${problems.length} problem(s))`);
  process.exit(1);
}
console.log('\nLANG VERIFY OK');
