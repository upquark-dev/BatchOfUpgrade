/**
 * Real-execution judge of the in-app upgrade.
 *
 * Why this exists:
 *   The in-app upgrade is the one place where the app CHANGES the machine.
 *   Two things must be true beyond "the code looks right":
 *     * the execution machinery really works - a command runs, its output is
 *       streamed, a failing command is a failure, a running command can be
 *       stopped (and really dies);
 *     * nothing runs without the user confirming it in the native dialog.
 *
 * What it proves:
 *   1. a real command runs and its output reaches the log;
 *   2. a real failing command is counted as a failure (any exit code other
 *      than 0 - including the negative code winget reports);
 *   3. "stop" kills the running process and the remaining packages are not
 *      started (the run finishes in seconds, not in the time the command
 *      would need);
 *   4. in the PACKAGED app the button is disabled without a selection, becomes
 *      enabled with one, and clicking it opens the native confirmation - which
 *      the judge dismisses, so that NOTHING is upgraded here;
 *   5. after the dismissal the app says that nothing was executed.
 *
 * It never upgrades anything: the confirmation is always cancelled and the
 * only commands that really run are harmless ones (echo, exit, ping).
 *
 * Run from the project root:  cd app && npm run verify:runner
 * The UI part needs the packaged app:  cd app && npm run package
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRunController, runItems } from '../out/src/main/runner.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const EXE = path.join(ROOT, 'dist', 'BatchOfUpgrade', 'BatchOfUpgrade.exe');
const WORK = path.join(ROOT, 'tmp', 'verify-runner');
const PORT = 9259;

const problems = [];
const fail = (msg) => problems.push(msg);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.mkdirSync(WORK, { recursive: true });

/** A harmless command for the real execution part. */
function command(key, argv, shell = false) {
  return {
    key,
    kind: 'winget',
    label: key,
    exe: 'cmd.exe',
    argv,
    shell,
    command: ['cmd.exe', ...argv].join(' '),
  };
}

// ------------------------------------------------- 1. a real command runs
{
  const events = [];
  const summary = await runItems([command('echo', ['/d', '/c', 'echo hello-from-runner'])], {
    onEvent: (e) => events.push(e),
  });
  const text = events
    .filter((e) => e.type === 'output')
    .map((e) => e.text)
    .join('\n');
  if (summary.ok !== 1) fail(`the successful command was not counted: ${JSON.stringify(summary)}`);
  if (!text.includes('hello-from-runner')) fail(`the output was not streamed: ${JSON.stringify(text)}`);
  if (!events.some((e) => e.type === 'summary')) fail('the summary event is missing');
  if (!problems.length) console.log('OK: a real command runs and its output is streamed');
}

// --------------------------------------------- 2. a failing command is a failure
{
  const events = [];
  const summary = await runItems([command('fail', ['/d', '/c', 'exit 5'])], {
    onEvent: (e) => events.push(e),
  });
  const done = events.find((e) => e.type === 'done');
  if (summary.failed !== 1) fail(`a failing command was not counted as a failure: ${JSON.stringify(summary)}`);
  if (!done || done.ok !== false) fail('the failing command was reported as a success');
  if (!done || done.code !== 5) fail(`the exit code was not reported: ${JSON.stringify(done)}`);
  if (!problems.length) console.log('OK: a real failing command is counted as a failure');
}

// ------------------------------------- 2b. a NEGATIVE exit code is a failure too
{
  const events = [];
  const summary = await runItems([command('negative', ['/d', '/c', 'exit -1'])], {
    onEvent: (e) => events.push(e),
  });
  const done = events.find((e) => e.type === 'done');
  console.log(`negative exit code as seen by node: ${done ? done.code : 'none'}`);
  if (summary.failed !== 1) {
    fail(`a non-zero exit code was not counted as a failure: ${JSON.stringify(summary)}`);
  } else {
    console.log('OK: a non-zero exit code (even a negative one) is a failure');
  }
}

// ------------------------------------------------- 3. stopping really stops
{
  const controller = createRunController();
  const events = [];
  let armed = true;
  const started = Date.now();
  const summary = await runItems(
    [
      command('slow', ['/d', '/c', 'ping -n 30 127.0.0.1 > nul']),
      command('after', ['/d', '/c', 'echo must-not-run']),
    ],
    {
      onEvent: (e) => events.push(e),
      isCancelled: () => controller.cancelled,
      onSpawn: (child) => {
        controller.child = child;
        if (armed) {
          armed = false;
          // the user hits "stop" while the first command is still running
          setTimeout(() => controller.cancel(), 1500);
        }
      },
    },
  );
  const elapsed = Date.now() - started;
  const secondStarted = events.some((e) => e.type === 'start' && e.key === 'after');
  if (secondStarted) fail('a package was started although the run was stopped');
  if (summary.cancelled !== 2) fail(`the cancelled packages were not counted: ${JSON.stringify(summary)}`);
  if (summary.failed !== 0) fail(`a stopped package was counted as failed: ${JSON.stringify(summary)}`);
  if (elapsed > 15000) fail(`the run did not stop (${elapsed} ms - the command needs 30 s)`);
  if (!problems.length) {
    console.log(`OK: "stop" killed the running process after ${elapsed} ms, the rest was not started`);
  }
}

// ------------------------------------------------ 4. the packaged app's gate
if (!fs.existsSync(EXE)) {
  fail(`${EXE} is missing - run "cd app && npm run package" first`);
} else {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = spawn(EXE, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(ROOT, 'tmp', 'verify-runner-appdata')}`], {
    cwd: path.dirname(EXE),
    env,
    stdio: 'ignore',
  });
  try {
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
    const evaluate = (expression) =>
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
            params: { expression, returnByValue: true },
          }),
        );
      });

    await evaluate('1');

    // wait for the winget scan
    let status = '';
    for (let i = 0; i < 60; i += 1) {
      status = String(await evaluate(`document.querySelector('#status')?.textContent || ''`));
      if (status.includes('个可升级') || status.includes('失败')) break;
      await sleep(1000);
    }
    console.log(`app status: ${status}`);

    // the button exists and is disabled without a selection
    const before = String(
      await evaluate(`(() => {
        const b = document.getElementById('runNow');
        return b ? JSON.stringify({ exists: true, disabled: b.disabled, text: b.textContent.trim() }) : JSON.stringify({ exists: false });
      })()`),
    );
    const beforeJson = JSON.parse(before);
    if (!beforeJson.exists) fail('the "立即升级所选" button is missing');
    if (!beforeJson.disabled) fail('the button is enabled although nothing is selected');

    // select a package - the button must become enabled
    await evaluate(`(() => {
      const box = document.querySelector('#rows input[type=checkbox]');
      if (box) box.click();
      return 'clicked';
    })()`);
    await sleep(500);
    const after = String(
      await evaluate(`document.getElementById('runNow') ? String(document.getElementById('runNow').disabled) : 'missing'`),
    );
    if (after === 'missing') fail('the button disappeared after the selection');
    else if (after !== 'false') fail('the button is still disabled although a package is selected');

    // click it: the native confirmation must appear ...
    await evaluate(`(() => { document.getElementById('runNow').click(); return 'fired'; })()`, false);
    const winFile = path.join(WORK, 'dialog_windows.txt');
    let opened = false;
    for (let i = 0; i < 20; i += 1) {
      const res = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          path.join(HERE, 'dialog_probe.ps1'),
          '-Out',
          winFile,
        ],
        { encoding: 'utf8' },
      );
      const text = fs.existsSync(winFile) ? fs.readFileSync(winFile, 'utf8') : '';
      if (/#32770/.test(text) && /确认升级/.test(text)) {
        opened = true;
        break;
      }
      await sleep(1000);
    }
    if (!opened) {
      fail('the native confirmation did not appear');
    } else {
      console.log('OK: the native confirmation appeared');
      // ... and the judge cancels it, so that nothing is upgraded here
      const res = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          path.join(HERE, 'dialog_confirm.ps1'),
          '-Out',
          winFile,
        ],
        { encoding: 'utf8' },
      );
      console.log(String(res.stdout || '').trim());
      if (!/CLICKED/.test(String(res.stdout || ''))) {
        fail('the confirmation could not be dismissed');
      }
    }

    // nothing was executed and the app says so
    await sleep(1500);
    const after2 = String(
      await evaluate(`(() => {
        const status = document.querySelector('#status')?.textContent || '';
        const panel = document.querySelector('#runModal');
        const log = document.querySelector('#runText')?.textContent || '';
        return JSON.stringify({
          status,
          panelOpen: panel ? !panel.classList.contains('hidden') : null,
          log,
        });
      })()`),
    );
    const afterJson = JSON.parse(after2);
    console.log(`after the dismissal: ${JSON.stringify(afterJson)}`);
    if (!afterJson.status.includes('已取消')) {
      fail(`the app does not report the cancellation: ${afterJson.status}`);
    }
    if (afterJson.panelOpen) fail('the log panel was opened although nothing was executed');
    if (afterJson.log.trim()) fail(`something was executed although the confirmation was cancelled: ${afterJson.log}`);
    if (!problems.length) console.log('OK: cancelling the confirmation executes nothing');
  } catch (err) {
    fail(`the UI check failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    try {
      app.kill();
    } catch {
      /* already gone */
    }
  }
}

if (problems.length) {
  for (const p of problems) console.error(`FAIL: ${p}`);
  process.exit(1);
}
console.log('RUNNER VERIFY OK');
