/**
 * End-to-end verification of the native "save as" dialog.
 *
 * Launches the packaged green build, drives the real renderer over CDP, and
 * proves three things:
 *   1. clicking 生成批处理脚本 opens the native Windows save dialog;
 *   2. cancelling it writes nothing and the UI says 已取消，未生成文件;
 *   3. confirming it writes the scripts into the directory the user picked,
 *      named after the base name derived from the file name they typed
 *      ("MyScripts.bat" -> "MyScripts-Winget.bat"), pure ASCII with CRLF.
 *
 * Run from the project root:  node app/scripts/verify-save-dialog.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const ROOT = path.resolve(APP_DIR, '..');
const EXE = path.join(ROOT, 'dist', 'BatchOfUpgrade', 'BatchOfUpgrade.exe');
const PORT = 9241;
const WORK = path.join(ROOT, 'tmp', 'verify-save-dialog');
const TARGET_DIR = path.join(WORK, 'savedir');
const CHOSEN_FILE = path.join(TARGET_DIR, 'MyScripts.bat');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function run(script, args) {
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, script), ...args],
    { encoding: 'utf8' },
  );
  return (res.stdout || '') + (res.stderr || '');
}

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
    await sleep(1000);
  }
  throw new Error('no renderer page found');
}

if (!fs.existsSync(EXE)) {
  console.error(`FAIL: ${EXE} is missing - run "cd app && npm run package" first`);
  process.exit(1);
}

fs.mkdirSync(TARGET_DIR, { recursive: true });
for (const f of fs.readdirSync(TARGET_DIR)) {
  fs.unlinkSync(path.join(TARGET_DIR, f));
}

// The host injects ELECTRON_RUN_AS_NODE=1, which turns the exe into plain node.
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const app = spawn(EXE, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(ROOT, 'tmp', 'verify-save-dialog-appdata')}`], {
  cwd: path.dirname(EXE),
  env,
  detached: false,
  stdio: 'ignore',
});

let failed = false;
try {
  const page = await findPage();
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });

  let seq = 0;
  function evaluate(expression, awaitPromise = true) {
    return new Promise((resolve, reject) => {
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
  }

  const winFile = path.join(WORK, 'dialog_windows.txt');
  const dialogVisible = () => {
    run('dialog_probe.ps1', ['-Out', winFile]);
    const text = fs.existsSync(winFile) ? fs.readFileSync(winFile, 'utf8') : '';
    return /#32770/.test(text) && /选择保存位置/.test(text);
  };

  // The scan runs in the background - wait until the table has rows, otherwise
  // "select all" would select nothing and no dialog would open.
  let ready = false;
  for (let i = 0; i < 60; i += 1) {
    const rows = await evaluate(`document.querySelectorAll('#rows tr').length`);
    const status = String(await evaluate(`document.getElementById('status').textContent`));
    if (Number(rows) > 0 && /发现/.test(status)) {
      ready = true;
      console.log(`scan finished: ${status}`);
      break;
    }
    await sleep(1000);
  }
  if (!ready) {
    console.error('FAIL: the package list never appeared');
    process.exit(1);
  }

  // 1. the dialog opens
  await evaluate(
    `(() => {
       document.getElementById('selectAll').click();
       document.getElementById('generate').click();
       return 'clicked';
     })()`,
    false,
  );
  await sleep(4000);
  if (!dialogVisible()) {
    console.error('FAIL: no native save dialog appeared');
    process.exit(1);
  }
  console.log('OK: the native save dialog is open');

  // 2. cancelling writes nothing
  run('dialog_probe.ps1', ['-Action', 'close', '-Out', winFile]);
  await sleep(2500);
  const statusAfterCancel = String(await evaluate(`document.getElementById('status').textContent`));
  console.log('status after cancel:', statusAfterCancel);
  if (!statusAfterCancel.includes('已取消')) {
    console.error('FAIL: cancelling was not handled');
    process.exit(1);
  }
  if (fs.readdirSync(TARGET_DIR).length !== 0) {
    console.error('FAIL: cancelling still wrote files');
    process.exit(1);
  }
  console.log('OK: cancelling writes nothing');

  // 3. confirming writes into the chosen directory
  console.log('status before 2nd click:', await evaluate(`document.getElementById('status').textContent`));
  console.log('button disabled:', await evaluate(`document.getElementById('generate').disabled`));
  console.log('2nd click result:', await evaluate(
    `(() => { document.getElementById('generate').click(); return 'clicked'; })()`,
    false,
  ));
  await sleep(2000);
  let opened = false;
  for (let i = 0; i < 15; i += 1) {
    if (dialogVisible()) {
      opened = true;
      break;
    }
    await sleep(1000);
  }
  console.log('windows snapshot:\n' + fs.readFileSync(path.join(WORK, 'dialog_windows.txt'), 'utf8'));
  console.log('status now:', await evaluate(`document.getElementById('status').textContent`));
  if (!opened) {
    console.error('FAIL: the save dialog did not open the second time');
    process.exit(1);
  }
  console.log(run('dialog_win32.ps1', ['-Path', CHOSEN_FILE, '-Out', winFile]).trim());

  await sleep(4000);
  const status = String(await evaluate(`document.getElementById('status').textContent`));
  console.log('status after save:', status);

  // only the winget tab was selected -> exactly one script, named after the
  // base name derived from the file name the user typed.
  const expected = path.join(TARGET_DIR, 'MyScripts-Winget.bat');
  if (!fs.existsSync(expected)) {
    console.error(`FAIL: ${expected} was not created`);
    process.exit(1);
  }
  for (const name of ['MyScripts-Npm.bat', 'MyScripts-Pip.bat']) {
    if (fs.existsSync(path.join(TARGET_DIR, name))) {
      console.error(`FAIL: ${name} was written although its source was not selected`);
      process.exit(1);
    }
  }
  const bytes = fs.readFileSync(expected);
  const text = bytes.toString('latin1');
  const nonAscii = [...bytes].filter((b) => b > 0x7f).length;
  const loneLF = (text.match(/(?<!\r)\n/g) || []).length;
  console.log(`file: ${expected}`);
  console.log(`bytes=${bytes.length} nonAscii=${nonAscii} loneLF=${loneLF}`);
  if (nonAscii !== 0 || loneLF !== 0) {
    console.error('FAIL: the written script is not pure ASCII / CRLF');
    process.exit(1);
  }
  console.log('OK: the chosen directory received the derived script');
  console.log('SAVE DIALOG VERIFY OK');
} finally {
  try {
    process.kill(app.pid);
  } catch {
    /* already gone */
  }
}
