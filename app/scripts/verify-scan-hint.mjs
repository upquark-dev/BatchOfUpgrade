/**
 * End-to-end verification of the "扫描中，请耐心等待！" window.
 *
 * Launches the packaged green build, drives the real renderer over CDP and
 * proves three things:
 *   1. while a scan runs, the hint window is visible and carries the text
 *      扫描中，请耐心等待！;
 *   2. when the scan is done, the hint is gone again - a failed scan must not
 *      leave it on the screen either;
 *   3. a second scan (the 重新扫描 button) shows it again.
 *
 * A unit test cannot prove this: the hint lives in the renderer, which only
 * exists in the running app.
 *
 * Run from the project root:  node app/scripts/verify-scan-hint.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const ROOT = path.resolve(APP_DIR, '..');
const EXE = path.join(ROOT, 'dist', 'BatchOfUpgrade', 'BatchOfUpgrade.exe');
const PORT = 9263;
const EXPECTED = '扫描中，请耐心等待！';

const problems = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fail(message) {
  problems.push(message);
  console.log(`FAIL: ${message}`);
}

function ok(message) {
  console.log(`OK: ${message}`);
}

if (!fs.existsSync(EXE)) {
  console.error(`FAIL: ${EXE} is missing - run "cd app && npm run package" first`);
  process.exit(1);
}

// The host injects ELECTRON_RUN_AS_NODE=1, which turns the exe into plain node.
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const app = spawn(EXE, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(ROOT, 'tmp', 'verify-scan-hint-appdata')}`], {
  cwd: path.dirname(EXE),
  env,
  stdio: 'ignore',
});

async function findPage() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const targets = await res.json();
      const page = targets.find((t) => t.type === 'page' && String(t.url).includes('index.html'));
      if (page) return page;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  throw new Error('no renderer page found');
}

try {
  const target = await findPage();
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

  /** Is the hint window on screen right now? */
  const hintVisible = async () =>
    (await evaluate(
      `(() => {
        const el = document.getElementById('scanModal');
        if (!el) return 'missing';
        return el.classList.contains('hidden') ? 'hidden' : 'visible';
      })()`,
    )) === 'visible';

  const hintText = async () =>
    String(
      await evaluate(
        `(document.querySelector('#scanModal p') || {}).textContent || ''`,
      ),
    ).trim();

  const scanRunning = async () =>
    (await evaluate(`!!document.querySelector('#rescan') && document.querySelector('#rescan').disabled`)) ===
    true;

  await send('Runtime.enable');

  // --- 1. the startup scan shows the hint --------------------------------------
  let seenDuringStartup = false;
  for (let i = 0; i < 120; i += 1) {
    if (await hintVisible()) {
      seenDuringStartup = true;
      break;
    }
    await sleep(250);
  }
  if (seenDuringStartup) {
    const text = await hintText();
    if (text === EXPECTED) ok(`the hint shows the expected text: ${text}`);
    else fail(`the hint says "${text}" - it should say "${EXPECTED}"`);
  } else {
    fail('the hint window never appeared during the startup scan');
  }

  // --- 2. the hint disappears when the scan is done -----------------------------
  let finished = false;
  for (let i = 0; i < 240; i += 1) {
    const status = String(await evaluate(`document.querySelector('#status')?.textContent || ''`));
    if (status.includes('个可升级') || status.includes('失败') || status.includes('错误')) {
      finished = true;
      break;
    }
    await sleep(500);
  }
  if (!finished) fail('the startup scan never finished');
  else ok('the startup scan finished');

  // the hint may still be on screen for a moment - it must go away
  let gone = false;
  for (let i = 0; i < 40; i += 1) {
    if (!(await hintVisible())) {
      gone = true;
      break;
    }
    await sleep(250);
  }
  if (gone) ok('the hint window is gone after the scan');
  else fail('the hint window is still on screen after the scan');

  // --- 3. a second scan shows it again ------------------------------------------
  await evaluate(`document.getElementById('rescan').click()`);
  let shownAgain = false;
  for (let i = 0; i < 80; i += 1) {
    if (await hintVisible()) {
      shownAgain = true;
      break;
    }
    await sleep(250);
  }
  if (shownAgain) ok('the 重新扫描 button shows the hint window again');
  else fail('the 重新扫描 button did not show the hint window');

  for (let i = 0; i < 240; i += 1) {
    if (!(await scanRunning()) && !(await hintVisible())) break;
    await sleep(500);
  }
  if (!(await hintVisible())) ok('the hint window closes again after the second scan');
  else fail('the hint window stayed on screen after the second scan');
} catch (err) {
  fail(`the verification crashed: ${err && err.message ? err.message : err}`);
} finally {
  try {
    app.kill();
  } catch {
    /* already gone */
  }
  // give the child processes a moment to go away
  spawnSync('powershell.exe', [
    '-NoProfile',
    '-Command',
    "Get-Process -Name 'BatchOfUpgrade' -ErrorAction SilentlyContinue | Stop-Process -Force",
  ]);
}

if (problems.length) {
  console.log(`\nSCAN HINT VERIFY FAILED (${problems.length} problem(s))`);
  process.exit(1);
}
console.log('\nSCAN HINT VERIFY OK');
