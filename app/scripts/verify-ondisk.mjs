/**
 * Real-execution judge of the "already on disk" cross-check.
 *
 * Why this exists (regression guard):
 *   The cross-check reads the Windows uninstall registry through a generated
 *   PowerShell snippet. A syntax error in that snippet - a trailing comma in
 *   the key array, for example - makes the whole read fail. The failure is
 *   invisible: the feature then looks like "nothing is installed" and never
 *   fires, while the registry holds hundreds of entries. Only really running
 *   it catches that class of defect.
 *
 * What it proves:
 *   1. the generated PowerShell parses (checked with PowerShell's own parser,
 *      no registry access needed - this is the deterministic part);
 *   2. the uninstall registry is really read on this machine (not an empty
 *      list, not an error);
 *   3. on real data a hint only appears when an install directory really holds
 *      a version-named subdirectory that is at least as new as the offered
 *      version - no false positives either;
 *   4. a package whose offered version really is on disk gets the hint, and
 *      the package carries it;
 *   5. the real renderer marks such a package with the "本机已有" badge.
 *
 * Nothing is installed: the winget output is only read.
 *
 * Run from the project root:  cd app && npm run verify:ondisk
 * The UI part needs the packaged app:  cd app && npm run package
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { applyOnDiskHints, captureUpgrade, parseUpgrades } from '../out/src/main/engine.js';
import {
  buildArpScript,
  findOnDiskUpgrades,
  installDirectory,
  readArpEntriesWithDiagnostics,
} from '../out/src/main/installed.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const EXE = path.join(ROOT, 'dist', 'BatchOfUpgrade', 'BatchOfUpgrade.exe');
const WORK = path.join(ROOT, 'tmp', 'verify-ondisk');
const PORT = 9257;

const problems = [];
const fail = (msg) => problems.push(msg);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Normalise a name the way the cross-check does (lower case, no punctuation). */
function key(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\s._\-()]/g, '');
}

/** The version of a version-named subdirectory, e.g. "2.4.2-26120201" -> "2.4.2". */
function versionOf(text) {
  const m = String(text ?? '').match(/^\d+(\.\d+)+/);
  return m ? m[0] : '';
}

/** Compare two dotted versions numerically. */
function newer(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x - y;
  }
  return 0;
}

fs.mkdirSync(WORK, { recursive: true });

// ---------------------------------------------------------------- 1. syntax
{
  const ps1 = path.join(WORK, 'arp.ps1');
  const check = path.join(WORK, 'parse-check.ps1');
  fs.writeFileSync(ps1, buildArpScript(path.join(WORK, 'arp.json')), 'utf8');
  fs.writeFileSync(
    check,
    [
      `$text = [System.IO.File]::ReadAllText('${ps1}')`,
      '$errors = $null',
      '[void][System.Management.Automation.Language.Parser]::ParseInput($text, [ref]$null, [ref]$errors)',
      'if ($errors -and $errors.Count -gt 0) { $errors | ForEach-Object { $_.Message }; exit 1 }',
      'exit 0',
    ].join('\r\n'),
    'utf8',
  );
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', check],
    { encoding: 'utf8' },
  );
  if (res.status !== 0) {
    fail(`the generated registry script does not parse: ${(res.stdout || '').trim()}`);
  } else {
    console.log('OK: the generated registry script parses');
  }
}

// ------------------------------------------------- 2. the real registry read
const arp = readArpEntriesWithDiagnostics();
if (arp.error) {
  fail(`the uninstall registry could not be read: ${arp.error}`);
} else if (!arp.entries.length) {
  fail('the uninstall registry returned no entries');
} else {
  console.log(`OK: the uninstall registry was read (${arp.entries.length} entries)`);
}

// --------------------------------------- 3. the cross-check on real winget data
let packages = [];
let hints = [];
try {
  const text = await captureUpgrade({ includeUnknown: false });
  packages = parseUpgrades(text);
  hints = findOnDiskUpgrades(packages, arp.entries);
  console.log(`winget: ${packages.length} upgradable packages, ${hints.length} on-disk hints`);
} catch (err) {
  fail(`the winget scan failed: ${err instanceof Error ? err.message : String(err)}`);
}

if (packages.length) {
  // Independent expectation: walk the registry and the file system again.
  const expected = new Set();
  for (const pkg of packages) {
    const offered = versionOf(pkg.latest);
    if (!offered) continue;
    for (const entry of arp.entries) {
      if (key(entry.displayName) !== key(pkg.name)) continue;
      const dir = installDirectory(entry);
      if (!dir) continue;
      let subs = [];
      try {
        subs = fs.readdirSync(dir, { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .map((e) => e.name);
      } catch {
        continue;
      }
      for (const sub of subs) {
        const onDisk = versionOf(sub);
        if (!onDisk) continue;
        if (newer(onDisk, offered) >= 0) expected.add(pkg.id);
      }
    }
  }
  const actual = new Set(hints.map((h) => h.id));
  for (const id of expected) {
    if (!actual.has(id)) fail(`the package ${id} has a newer version on disk but got no hint`);
  }
  for (const id of actual) {
    if (!expected.has(id)) fail(`the package ${id} got a hint although nothing newer is on disk`);
  }
  if (!problems.length) {
    console.log('OK: every hint matches the version directories on disk');
  }
  if (expected.size) {
    console.log(`on-disk hints on this machine: ${[...expected].join(', ')}`);
  } else {
    console.log('note: no package on this machine has the offered version on disk');
  }
}

// ------------------------------------ 4. a package that is really on disk
{
  const dir = path.join(WORK, 'fixture', 'Demo App');
  fs.mkdirSync(path.join(dir, '2.4.3'), { recursive: true });
  const pkg = { id: 'Demo.DemoApp', name: 'Demo App', latest: '2.4.3' };
  const found = findOnDiskUpgrades([pkg], [
    {
      displayName: 'Demo App',
      displayVersion: '1.0.0',
      installLocation: dir,
      uninstallString: '',
    },
  ]);
  if (found.length !== 1 || found[0].onDiskVersion !== '2.4.3') {
    fail(`the fixture package did not get a hint: ${JSON.stringify(found)}`);
  } else {
    const patched = applyOnDiskHints(
      [
        { kind: 'winget', key: 'winget:Demo.DemoApp', id: 'Demo.DemoApp', name: 'Demo App', current: '1.0.0', latest: '2.4.3', detail: 'winget' },
        { kind: 'winget', key: 'winget:Other.App', id: 'Other.App', name: 'Other App', current: '1.0.0', latest: '2.0.0', detail: 'winget' },
      ],
      found,
    );
    const hit = patched.find((p) => p.id === 'Demo.DemoApp');
    const other = patched.find((p) => p.id === 'Other.App');
    if (!hit || hit.onDiskVersion !== '2.4.3') {
      fail('the hint was not attached to the package');
    } else if (other && other.onDiskVersion !== undefined) {
      fail('the hint leaked into another package');
    } else {
      console.log('OK: a package that is on disk gets the hint and keeps it');
    }
  }
}

// ------------------------------------------------- 5. the real renderer badge
if (!fs.existsSync(EXE)) {
  fail(`${EXE} is missing - run "cd app && npm run package" first`);
} else {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = spawn(EXE, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(ROOT, 'tmp', 'verify-ondisk-appdata')}`], {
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

    // A synthetic package with the hint - the detection itself is proven by
    // the data part above, here the RENDERING is what is under test.
    const result = JSON.parse(
      String(
        await evaluate(`(() => {
          state.sources.winget.packages = [{
            kind: 'winget', key: 'winget:Verify.OnDisk', id: 'Verify.OnDisk',
            name: 'Verify OnDisk', current: '1.0.0', latest: '2.0.0',
            detail: 'winget', onDiskVersion: '2.0.0',
          }];
          state.sources.winget.checked = new Set();
          render();
          const tr = document.querySelector('#rows tr');
          const mark = tr ? tr.querySelector('.ondisk-mark') : null;
          const style = mark ? getComputedStyle(mark) : null;
          return JSON.stringify({
            rowClass: tr ? tr.className : '',
            markText: mark ? mark.textContent : '',
            markBackground: style ? style.backgroundColor : '',
            rowTitle: tr ? (tr.getAttribute('title') || '') : '',
          });
        })()`),
      ),
    );
    console.log('rendered row:', JSON.stringify(result));
    if (!result.rowClass.includes('on-disk')) fail('the row is not marked as "on disk"');
    if (result.markText !== '本机已有') fail('the badge text is missing');
    if (!result.rowTitle.includes('2.0.0')) fail('the row does not mention the version on disk');
    if (!result.markBackground || result.markBackground === 'rgba(0, 0, 0, 0)') {
      fail('the badge has no visible background - the style sheet did not ship');
    }
    if (!problems.length) console.log('OK: the real renderer shows the "本机已有" badge');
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
console.log('ON-DISK VERIFY OK');
