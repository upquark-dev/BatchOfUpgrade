/**
 * The result dialog of an in-app upgrade.
 *
 * What it proves:
 *   1. after a run that failed, a NATIVE dialog appears;
 *   2. the dialog names the package that did not make it - and why;
 *   3. the dialog carries the counters of the run;
 *   4. the dialog can be dismissed and the app keeps working.
 *
 * Nothing is ever installed: the judge puts a FAKE npm.cmd in front of the
 * PATH. It answers "npm outdated" with one package that cannot exist and
 * fails the install - so the whole chain runs for real (scan -> selection ->
 * confirmation -> spawn -> failure -> dialog) without touching the machine.
 *
 * Run from the project root:  cd app; npm run package; npm run verify:failures
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const EXE = path.join(ROOT, 'dist', 'BatchOfUpgrade', 'BatchOfUpgrade.exe');
const WORK = path.join(ROOT, 'tmp', 'verify-failures');
const FAKE_DIR = path.join(WORK, 'fakenpm');
const PORT = 9266;

/** A package that cannot exist - nothing is ever installed. */
const GHOST = 'batchofupgrade-ghost-pkg-9f3a2b';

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
fs.mkdirSync(FAKE_DIR, { recursive: true });

/**
 * The fake npm.
 *
 * * "npm --version"      -> a version
 * * "npm outdated ..."   -> one outdated package that cannot exist
 * * "npm install ..."    -> an npm error and exit code 1
 *
 * Pure ASCII, CRLF - a .cmd file the way cmd.exe expects it.
 */
const FAKE_NPM = [
  '@echo off',
  'setlocal',
  'set "ARGS=%*"',
  'echo %ARGS%|findstr /i /c:"outdated" >nul',
  'if not errorlevel 1 goto OUTDATED',
  'echo %ARGS%|findstr /i /c:"--version" >nul',
  'if not errorlevel 1 goto VERSION',
  'echo npm error code E404',
  `echo npm error 404 Not Found - GET https://registry.npmjs.org/${GHOST}`,
  'exit /b 1',
  ':VERSION',
  'echo 11.99.0',
  'exit /b 0',
  ':OUTDATED',
  `echo {"${GHOST}":{"current":"1.0.0","wanted":"2.0.0","latest":"2.0.0"}}`,
  'exit /b 0',
  '',
].join('\r\n');
fs.writeFileSync(path.join(FAKE_DIR, 'npm.cmd'), FAKE_NPM, 'latin1');

/** The host injects ELECTRON_RUN_AS_NODE=1, which turns the exe into plain node. */
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
// The fake npm must win over the real one.
//
// The environment variable is spelled "Path" on Windows - and a second entry
// named "PATH" would be a DIFFERENT variable for the child process (the
// environment block may carry both), which would leave the app without
// System32 on its PATH. So the existing key is changed, not a new one added.
const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
env[pathKey] = `${FAKE_DIR}${path.delimiter}${env[pathKey] || ''}`;

const app = spawn(
  EXE,
  [`--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(WORK, 'userdata')}`],
  {
    cwd: path.dirname(EXE),
    env,
    stdio: 'ignore',
  },
);

/** Run one of the PowerShell helpers. */
function ps(script, args) {
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, script), ...args],
    { encoding: 'utf8' },
  );
  return `${res.stdout || ''}${res.stderr || ''}`;
}

/** The visible windows of the app (one line per window). */
function windows() {
  const out = path.join(WORK, 'dialog_windows.txt');
  ps('dialog_probe.ps1', ['-Out', out]);
  return fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
}

/** Wait for a native dialog with that title. */
async function waitForDialog(title, tries = 30) {
  for (let i = 0; i < tries; i += 1) {
    const text = windows();
    if (new RegExp(`#32770\\|${title}\\|visible`).test(text)) return true;
    await sleep(1000);
  }
  return false;
}

try {
  // --- the renderer ------------------------------------------------------------
  let target = null;
  for (let i = 0; i < 60 && !target; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      target = list.find((t) => t.type === 'page' && String(t.url).includes('index.html'));
    } catch {
      /* not up yet */
    }
    if (!target) await sleep(1000);
  }
  if (!target) throw new Error('no renderer page found');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
  let seq = 0;
  const evaluate = (expression, awaitPromise = false) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const onMessage = (event) => {
        const msg = JSON.parse(event.data);
        if (msg.id !== id) return;
        ws.removeEventListener('message', onMessage);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result?.result?.value);
      };
      ws.addEventListener('message', onMessage);
      ws.send(
        JSON.stringify({
          id,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise, returnByValue: true },
        }),
      );
    });
  await evaluate('1');

  // --- 0. wait for the renderer ------------------------------------------------
  // The page exists before renderer.js has run - only then are its listeners
  // wired, and a click that lands earlier would simply be lost.
  let ready = false;
  for (let i = 0; i < 60 && !ready; i += 1) {
    ready = await evaluate(`document.querySelectorAll('#gridHead th').length > 0`);
    if (!ready) await sleep(500);
  }
  if (!ready) {
    fail('the renderer never came up');
    throw new Error('the renderer never came up');
  }

  // --- 1. the npm scan finds the ghost package ---------------------------------
  // The tab is clicked again and again until it really is the active one.
  for (let i = 0; i < 10; i += 1) {
    const active = await evaluate(
      `document.querySelector('.tab[data-tab="npm"]').classList.contains('active')`,
    );
    if (active) break;
    await evaluate(`document.querySelector('.tab[data-tab="npm"]').click()`);
    await sleep(300);
  }
  let row = '';
  for (let i = 0; i < 60; i += 1) {
    row = String(
      await evaluate(`(() => {
        const tr = document.querySelector('#rows tr');
        return tr ? tr.textContent.trim() : '';
      })()`),
    );
    if (row.includes(GHOST)) break;
    await sleep(1000);
  }
  if (row.includes(GHOST)) ok(`the npm scan found the package: ${row}`);
  else fail(`the npm scan did not find the package (row: "${row}")`);

  // --- 2. select it and start the upgrade --------------------------------------
  await evaluate(`(() => {
    const box = document.querySelector('#rows input[type=checkbox]');
    if (box) box.click();
    return 'clicked';
  })()`);
  await sleep(500);
  const enabled = String(
    await evaluate(`String(document.getElementById('runNow') && !document.getElementById('runNow').disabled)`),
  );
  if (enabled === 'true') ok('the "立即升级所选" button is enabled with the selection');
  else fail('the button stayed disabled although a package is selected');

  await evaluate(`(() => { document.getElementById('runNow').click(); return 'fired'; })()`);

  // --- 3. the confirmation ------------------------------------------------------
  if (!(await waitForDialog('确认升级'))) {
    fail('the native confirmation did not appear');
  } else {
    ok('the native confirmation appeared');
    // the judge ACCEPTS here - the upgrade of the ghost package fails, so
    // nothing is installed
    const res = ps('dialog_confirm.ps1', ['-ButtonText', '开始升级', '-Out', path.join(WORK, 'dialog_windows.txt')]);
    console.log(String(res).trim());
    if (!/CLICKED/.test(res)) fail(`the confirmation could not be accepted: ${res}`);
  }

  // --- 4. the result dialog names the failed package ---------------------------
  const appeared = await waitForDialog('升级结束', 40);
  if (!appeared) {
    fail('the result dialog did not appear');
    const text = windows();
    console.log(`--- the windows were:\n${text}`);
  } else {
    ok('the result dialog appeared');
    // the text of a modern message box lives in DirectUI controls - it is read
    // with UI Automation, not with the child windows
    const children = path.join(WORK, 'dialog_text.txt');
    const read = ps('dialog_text.ps1', ['-Title', '升级结束', '-Out', children]);
    console.log(`--- the dialog reader said: ${String(read).trim()}`);
    const dump = fs.existsSync(children) ? fs.readFileSync(children, 'utf8') : '';
    console.log(`--- the dialog text:\n${dump}`);
    if (dump.includes(GHOST)) ok(`the dialog names the failed package: ${GHOST}`);
    else fail(`the dialog does not name the failed package:\n${dump}`);
    if (/退出码 1/.test(dump)) ok('the dialog carries the exit code');
    else if (dump.includes('E404')) ok('the dialog carries the reason of the failure');
    else fail(`the dialog carries neither the exit code nor the reason:\n${dump}`);
    if (/失败 1/.test(dump)) ok('the dialog carries the counters of the run');
    else fail(`the dialog does not carry the counters:\n${dump}`);

    // --- 5. the dialog can be dismissed ----------------------------------------
    const res = ps('dialog_confirm.ps1', ['-ButtonText', '确定', '-Out', path.join(WORK, 'dialog_windows.txt')]);
    console.log(String(res).trim());
    if (!/CLICKED/.test(res)) fail(`the result dialog could not be dismissed: ${res}`);
    else ok('the result dialog was dismissed');

    const status = String(await evaluate(`document.querySelector('#status')?.textContent || ''`));
    if (status.includes('失败 1')) ok(`the status line agrees: ${status}`);
    else fail(`the status line does not agree: "${status}"`);
  }
} catch (err) {
  fail(`the verification crashed: ${err && err.message ? err.message : err}`);
} finally {
  try {
    app.kill();
  } catch {
    /* already gone */
  }
  spawnSync('powershell.exe', [
    '-NoProfile',
    '-Command',
    "Get-Process -Name 'BatchOfUpgrade' -ErrorAction SilentlyContinue | Stop-Process -Force",
  ]);
}

if (problems.length) {
  console.log(`\nFAILURES VERIFY FAILED (${problems.length} problem(s))`);
  process.exit(1);
}
console.log('\nFAILURES VERIFY OK');
