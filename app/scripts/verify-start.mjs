/**
 * The launcher really works.
 *
 * Two things are proved by really running it:
 *   1. the "downloaded from the internet" mark (Zone.Identifier) is gone from
 *      the whole folder afterwards - that is what SmartScreen reacts to;
 *   2. the program next to the launcher is really started.
 *
 * The program is a stand-in: a copy of powershell.exe, so the judge can see
 * that a process started from the test folder (and then it is stopped again).
 *
 * Run from the project root:  cd app; npm run verify:start
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const ROOT = path.resolve(APP_DIR, '..');
const WORK = path.join(ROOT, 'tmp', 'verify-start');
const CMD = path.join(APP_DIR, 'scripts', 'Start.cmd');

const problems = [];
const fail = (message) => {
  problems.push(message);
  console.log(`FAIL: ${message}`);
};
const ok = (message) => console.log(`OK: ${message}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!fs.existsSync(CMD)) {
  console.error(`the launcher is missing: ${CMD}`);
  process.exit(2);
}

fs.rmSync(WORK, { recursive: true, force: true });
fs.mkdirSync(path.join(WORK, 'sub'), { recursive: true });

// the launcher and a stand-in for the program.
// The stand-in is a copy of cmd.exe: started without arguments it waits at its
// prompt (it never reads the input of the launcher) and stays open, so the
// judge can see that the program next to the launcher really was started.
fs.copyFileSync(CMD, path.join(WORK, 'Start.cmd'));
const systemRoot = process.env.SystemRoot || 'C:\\Windows';
let standIn = null;
for (const name of ['cmd.exe', 'charmap.exe', 'osk.exe']) {
  const candidate = path.join(systemRoot, 'System32', name);
  if (fs.existsSync(candidate)) {
    standIn = candidate;
    break;
  }
}
if (!standIn) {
  console.error('no system program found - cannot stand in for the application');
  process.exit(2);
}
fs.copyFileSync(standIn, path.join(WORK, 'BatchOfUpgrade.exe'));

// two files that carry the mark, like a program that was downloaded
const marked = [
  path.join(WORK, 'marked.txt'),
  path.join(WORK, 'sub', 'marked-nested.txt'),
];
for (const file of marked) {
  fs.writeFileSync(file, 'downloaded\n');
  const res = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `Set-Content -LiteralPath '${file}' -Value 'Zone.Identifier=3' -Stream Zone.Identifier`,
    ],
    { encoding: 'utf8' },
  );
  if (res.status !== 0) fail(`the test file could not be marked: ${res.stderr}`);
}

/** The names of the alternate data streams of a file. */
function streams(file) {
  const res = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `(Get-Item -LiteralPath '${file}' -Stream * -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Stream) -join ','`,
    ],
    { encoding: 'utf8' },
  );
  return (res.stdout || '').trim();
}

const before = marked.map((f) => streams(f));
if (!before.every((s) => s.includes('Zone.Identifier'))) {
  fail(`the test files do not carry the mark: ${JSON.stringify(before)}`);
} else {
  ok('the test files carry the "downloaded from the internet" mark');
}

// really run the launcher
// The launcher starts the program, and the program stays open - so the judge
// must not wait for the launcher to finish.
const run = spawn('cmd.exe', ['/c', 'Start.cmd'], {
  cwd: WORK,
  stdio: 'ignore',
  windowsHide: true,
});
console.log('launcher started');

// The launcher works in the background: it unblocks the folder first and
// then starts the program. Both have to show up - give it time.
let allClean = false;
let started = null;
for (let i = 0; i < 60; i += 1) {
  allClean = marked.every((file) => !streams(file).includes('Zone.Identifier'));
  if (!started) {
    const res = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        // the stand-in is named like the program, not like powershell
        `(Get-CimInstance Win32_Process -Filter "Name='BatchOfUpgrade.exe'" | Where-Object { $_.ExecutablePath -like '${WORK}\\*' } | Select-Object -First 1 -ExpandProperty ProcessId)`,
      ],
      { encoding: 'utf8' },
    );
    const pid = (res.stdout || '').trim();
    if (pid) started = pid;
  }
  if (allClean && started) break;
  await sleep(500);
}

// the mark has to be gone - on every file of the folder
if (allClean) ok('the launcher removed the mark from the whole folder');
else {
  for (const file of marked) {
    const after = streams(file);
    if (after.includes('Zone.Identifier')) fail(`the mark is still on ${file} (${after})`);
  }
}
if (started) {
  ok(`the launcher started the program (process ${started})`);
  try {
    spawnSync('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `Stop-Process -Id ${started} -Force -ErrorAction SilentlyContinue`,
    ]);
  } catch {
    /* already gone */
  }
} else {
  fail('the launcher did not start the program');
}

if (problems.length) {
  console.log(`\nSTART VERIFY FAILED (${problems.length} problem(s))`);
  process.exit(1);
}
console.log('\nSTART VERIFY OK');
