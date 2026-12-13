/**
 * Capture the screenshots used in README.md.
 *
 * The pictures must show the REAL interface - a hand made mock would drift
 * away from the app. So the packaged green build is launched and the real
 * renderer is driven through CDP; the PNGs are taken with Page.captureScreenshot
 * (no window chrome, no screen grabbing of an occluded window).
 *
 * The script also reports the document title of the running build - the title
 * carries the version, so a screenshot and the title always belong together.
 *
 * Run from the project root:  cd app; npm run package; node scripts/capture-screenshots.mjs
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
const DOCS = path.join(ROOT, 'docs');
const PORT = 9261;

/** The viewport of the captured images (CSS pixels). */
const WIDTH = 1000;
const HEIGHT = 623;
/** The device pixel ratio of the images: 1462 x 911 pixels. */
const SCALE = 1.462;

if (!fs.existsSync(EXE)) {
  console.error(`packaged app not found: ${EXE}`);
  console.error('build it first:  cd app; npm run package');
  process.exit(2);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const app = spawn(EXE, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(ROOT, 'tmp', 'capture-screenshots-appdata')}`], {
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

  const shot = async (file) => {
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    if (!r?.data) throw new Error(`no image data for ${file}`);
    fs.writeFileSync(path.join(DOCS, file), Buffer.from(r.data, 'base64'));
    console.log(`OK: docs/${file}`);
  };

  await send('Runtime.enable');
  await send('Page.enable');
  // A fixed viewport makes the pictures independent of the window size.
  await send('Emulation.setDeviceMetricsOverride', {
    width: WIDTH,
    height: HEIGHT,
    deviceScaleFactor: SCALE,
    mobile: false,
  });

  // wait for the winget scan - a failed scan ends the wait as well, the status
  // line then says what went wrong instead of staying empty
  let status = '';
  for (let i = 0; i < 90; i += 1) {
    status = (await evaluate(`document.querySelector('#status')?.textContent || ''`)) || '';
    if (status.includes('个可升级') || status.includes('失败') || status.includes('错误')) break;
    await sleep(1000);
  }
  console.log('status:', status);

  // The title of the page is the title of the window (Electron) and carries
  // the version of the running build.
  const title = await evaluate('document.title');
  console.log('document.title:', title);

  await shot('screenshot-winget.png');

  // check the first three packages and open the preview
  await evaluate(`(() => {
    const boxes = [...document.querySelectorAll('#rows td.pick input[type=checkbox]')].slice(0, 3);
    for (const b of boxes) b.click();
    return boxes.length;
  })()`);
  await evaluate(`document.getElementById('preview').click()`);
  for (let i = 0; i < 30; i += 1) {
    const open = await evaluate(
      `!document.getElementById('modal').classList.contains('hidden')`,
    );
    if (open) break;
    await sleep(500);
  }
  await sleep(500);
  await shot('screenshot-preview.png');

  // the settings panel - it holds the language option and the update entry
  await evaluate(`document.getElementById('closeModal').click()`);
  await sleep(300);
  await evaluate(`document.getElementById('openSettings').click()`);
  await sleep(600);
  await shot('screenshot-settings.png');
} finally {
  try {
    app.kill();
  } catch {
    /* already gone */
  }
}
