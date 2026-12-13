/**
 * Show what the real app renders for a given winget package.
 *
 * This is a DIAGNOSTIC tool, not a pass/fail judge: it launches the packaged
 * app from dist/, drives the real renderer through CDP and dumps the status
 * line plus the row of the requested package - the table as the USER sees it.
 *
 * The packaged app must be up to date, otherwise the OLD build is shown:
 *   cd app; npm run package
 *   node scripts/show-row.mjs "QwenWork"
 *
 * The host injects ELECTRON_RUN_AS_NODE=1, which makes the exe run as plain
 * node and exit at once - it must be REMOVED, not just emptied.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const EXE = path.join(ROOT, 'dist', 'BatchOfUpgrade', 'BatchOfUpgrade.exe');
const PORT = 9251;
const WANT = process.argv[2] || 'QwenWork';

if (!fs.existsSync(EXE)) {
  console.error(`packaged app not found: ${EXE}`);
  console.error('build it first:  cd app; npm run package');
  process.exit(2);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const app = spawn(EXE, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(ROOT, 'tmp', 'show-row-appdata')}`], {
  cwd: path.dirname(EXE),
  env,
  stdio: 'ignore',
});

async function page() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const p = list.find((t) => t.type === 'page' && String(t.url).includes('index.html'));
      if (p) return p;
    } catch {
      /* not up yet */
    }
    await sleep(1000);
  }
  throw new Error('no renderer page');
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

  await send('Runtime.enable');
  // wait for the winget scan to finish - a failed scan also ends the wait, the
  // status line then says what went wrong instead of staying empty
  let status = '';
  for (let i = 0; i < 60; i += 1) {
    status = (await evaluate(`document.querySelector('#status')?.textContent || ''`)) || '';
    if (status.includes('个可升级') || status.includes('失败') || status.includes('错误')) break;
    await sleep(1000);
  }

  const rows = await evaluate(`(() => {
    const trs = [...document.querySelectorAll('#rows tr')];
    const out = [];
    for (const tr of trs) {
      const cells = [...tr.querySelectorAll('td')].map(td => td.textContent.trim());
      out.push({
        cells,
        onDisk: !!tr.querySelector('.ondisk-mark'),
        title: tr.getAttribute('title') || '',
      });
    }
    return JSON.stringify(out);
  })()`);

  const all = JSON.parse(rows || '[]');
  const found = all.filter((r) => r.cells.join(' ').includes(WANT));

  console.log(
    JSON.stringify(
      {
        want: WANT,
        status,
        total: all.length,
        found,
        onDisk: all.filter((r) => r.onDisk),
      },
      null,
      2,
    ),
  );
} finally {
  try {
    app.kill();
  } catch {
    /* already gone */
  }
}
