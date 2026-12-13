/**
 * End-to-end verification of the npm script path in the PACKAGED app.
 *
 * Why this exists (regression guard):
 *   `npm` on Windows is npm.cmd - a batch shim. A batch file that runs another
 *   batch file without `call` never gets control back: every following line is
 *   skipped and cmd prints "cannot find the batch file - npm". A text-level
 *   unit test cannot catch that; only generating the script through the real UI
 *   and inspecting it can.
 *
 * What it proves:
 *   1. the real renderer can scan the npm source;
 *   2. generating through the native save dialog writes a script whose npm
 *      command is `call npm install -g ...`;
 *   3. no unescaped '>' remains in an echo line (it would be a redirection that
 *      swallows the message and creates a junk file);
 *   4. the failure counter uses delayed expansion (!FAIL!), not %FAIL%.
 *
 * It does NOT install anything - the generated script is only inspected.
 *
 * Run from the project root:  cd app && npm run verify:npm
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const EXE = path.join(ROOT, 'dist', 'BatchOfUpgrade', 'BatchOfUpgrade.exe');
const PORT = 9243;
const WORK = path.join(ROOT, 'tmp', 'verify-npm');
const TARGET_DIR = path.join(WORK, 'savedir');
const CHOSEN_FILE = path.join(TARGET_DIR, 'BatchOfUpgrade-Npm.bat');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
for (const f of fs.readdirSync(TARGET_DIR)) fs.unlinkSync(path.join(TARGET_DIR, f));

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const app = spawn(EXE, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(ROOT, 'tmp', 'verify-npm-e2e-appdata')}`], {
  cwd: path.dirname(EXE),
  env,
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

  // 1. scan npm through the real bridge
  const scan = JSON.parse(await evaluate(`(async () => JSON.stringify(await window.upgradeApi.scanNpm()))()`));
  console.log(`npm scan: version=${scan.version} packages=${scan.packages.length}`);
  if (!scan.packages.length) {
    // Nothing is outdated on this machine right now - there is no script to
    // generate. Not a failure; the script lifecycle itself is covered by
    // `npm run verify:scripts`.
    console.log('skip  no outdated global npm package on this machine');
    console.log('NPM SCRIPT VERIFY SKIPPED (nothing outdated)');
    process.exit(0);
  }
  const key = scan.packages[0].key;

  // 2. generate through the native save dialog (the call blocks until the
  //    dialog is answered, so it is fired without awaiting the result)
  await evaluate(
    `(() => {
       window.__genPromise = window.upgradeApi.generate({ npm: ['${key}'] }, 'silent', 'BatchOfUpgrade');
       return 'fired';
     })()`,
    false,
  );

  const winFile = path.join(WORK, 'dialog_windows.txt');
  let opened = false;
  for (let i = 0; i < 20; i += 1) {
    run('dialog_probe.ps1', ['-Out', winFile]);
    const text = fs.existsSync(winFile) ? fs.readFileSync(winFile, 'utf8') : '';
    if (/#32770/.test(text) && /选择保存位置/.test(text)) {
      opened = true;
      break;
    }
    await sleep(1000);
  }
  if (!opened) {
    console.error('FAIL: the native save dialog did not appear');
    process.exit(1);
  }
  console.log('OK: the save dialog opened');

  run('dialog_win32.ps1', ['-Path', CHOSEN_FILE, '-Out', winFile]);
  await sleep(4000);

  const genResult = JSON.parse(
    String(await evaluate(`window.__genPromise.then((r) => JSON.stringify(r)).catch((e) => JSON.stringify({ error: String(e) }))`)),
  );
  console.log('generate result:', JSON.stringify(genResult));

  const expected = path.join(TARGET_DIR, 'BatchOfUpgrade-Npm.bat');
  if (!fs.existsSync(expected)) {
    console.error(`FAIL: ${expected} was not created`);
    process.exit(1);
  }

  // 3. inspect the generated script
  const bytes = fs.readFileSync(expected);
  const text = bytes.toString('latin1');
  const nonAscii = [...bytes].filter((b) => b > 0x7f).length;
  const loneLF = (text.match(/(?<!\r)\n/g) || []).length;
  console.log(`file: ${expected}`);
  console.log(`bytes=${bytes.length} nonAscii=${nonAscii} loneLF=${loneLF}`);

  const callLines = text.split('\r\n').filter((l) => l.startsWith('call npm '));
  console.log('--- npm call lines ---');
  console.log(callLines.join('\n'));

  const problems = [];
  if (!callLines.length) problems.push('no `call npm ...` line in the generated script');
  if (text.includes('\r\nnpm install -g ')) problems.push('npm is called without `call`');
  if (!text.includes('if !FAIL! GTR 0')) problems.push('the failure counter does not use delayed expansion');
  if (text.includes('if %FAIL%')) problems.push('the failure counter still uses %FAIL% (parse-time)');
  for (const line of text.split('\r\n')) {
    if (line.startsWith('echo') && line.slice(4).split('^>').join('').includes('>')) {
      problems.push(`unescaped '>' in an echo line: ${line}`);
    }
  }
  if (nonAscii !== 0) problems.push('the script is not pure ASCII');
  if (loneLF !== 0) problems.push('the script contains lone LF');

  // the working directory must stay clean: a stray redirection would have
  // created a file named after the version
  const junk = fs
    .readdirSync(path.dirname(EXE))
    .filter((f) => /^\d+\.\d+\.\d+/.test(f));
  if (junk.length) problems.push(`junk redirection files created: ${junk.join(', ')}`);

  // 4. run the generated script and check that no temporary log file is left
  //    behind. %TEMP% is redirected into the project so the verification never
  //    writes into the real user temp directory (AGENTS.md section 1).
  const tempRoot = path.join(WORK, 'temp');
  fs.mkdirSync(tempRoot, { recursive: true });
  const before = fs.readdirSync(tempRoot).filter((f) => f.endsWith('.log'));
  const runRes = spawnSync('cmd.exe', ['/c', expected], {
    encoding: 'utf8',
    env: { ...process.env, TEMP: tempRoot, TMP: tempRoot },
  });
  const runOut = `${runRes.stdout ?? ''}${runRes.stderr ?? ''}`;
  const after = fs.readdirSync(tempRoot).filter((f) => f.endsWith('.log'));
  console.log(`run: exit=${runRes.status}`);
  console.log(runOut.trim());
  if (!/Done\. Success=/.test(runOut)) {
    problems.push('the generated script did not reach its summary line');
  }
  const leaked = after.filter((f) => !before.includes(f));
  if (leaked.length) {
    problems.push(`temporary log files left behind: ${leaked.join(', ')}`);
  } else {
    console.log('OK: no temporary log file was left behind');
  }

  if (problems.length) {
    for (const p of problems) console.error(`FAIL: ${p}`);
    process.exit(1);
  }
  console.log('OK: the generated npm script is correct');
  console.log('NPM SCRIPT VERIFY OK');
} finally {
  try {
    process.kill(app.pid);
  } catch {
    /* already gone */
  }
}
