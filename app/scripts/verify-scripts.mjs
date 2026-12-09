/**
 * Real-execution validation of the generated batch scripts.
 *
 * Why this exists (regression guard):
 *   `npm` on Windows is a .cmd shim (npm.cmd). A .cmd invoked from another
 *   .cmd WITHOUT `call` never hands control back: the remaining lines of the
 *   script are skipped and cmd prints "cannot find the batch file - npm".
 *   A unit test on the generated text cannot catch that - only running it can.
 *
 * Two phases:
 *   1. dry-run  - the external command is replaced by `echo`, so nothing is
 *      installed. Asserts the control flow: every call line runs, the
 *      counters add up, and the exit code reflects the failures.
 *   2. live npm - runs the real `call npm ...` line against a package that is
 *      already at its newest version (idempotent, installs nothing new).
 *
 * Run from the project root:  cd app && npm run verify:scripts
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderSourceBat } from '../out/src/main/bat.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(HERE, '..', '..');
/** All scratch files stay inside the project (AGENTS.md section 1). */
const SCRATCH_ROOT = path.join(PROJECT_ROOT, 'tmp');

const npmPkg = (over = {}) => ({
  kind: 'npm',
  key: 'npm:pnpm',
  id: 'pnpm',
  name: 'pnpm',
  current: '0.0.0',
  latest: '0.0.0',
  detail: 'global',
  ...over,
});

function run(cmd, args, extraEnv = {}) {
  try {
    const out = execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...extraEnv },
    });
    return { code: 0, out };
  } catch (err) {
    const e = err;
    return { code: e.status ?? -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

const dir = mkdtempSync(path.join(SCRATCH_ROOT, 'verify-scripts-'));
/**
 * Every script run gets %TEMP% redirected into the project, so the generated
 * scripts never touch the real user temp directory during verification
 * (AGENTS.md section 1) and the leftovers can be inspected here.
 */
const TEMP_ENV = { TEMP: path.join(dir, 'temp'), TMP: path.join(dir, 'temp') };
mkdirSync(TEMP_ENV.TEMP, { recursive: true });
const checks = [];

function check(name, ok, detail = '') {
  if (!ok) {
    console.error(`FAIL  ${name}${detail ? ` -- ${detail}` : ''}`);
    process.exitCode = 1;
    return;
  }
  checks.push(name);
  console.log(`ok    ${name}`);
}

// ---------------------------------------------------------------- phase 1
// Dry run: swap the npm command for `echo` so no package is installed.
{
  const real = renderSourceBat([npmPkg({ id: 'pkg-a', latest: '1.0.0' }), npmPkg({ id: 'pkg-b', latest: '2.0.0' })], 'npm', {
    mode: 'silent',
    timestamp: 'verify',
  });
  const dry = real.replace(/call npm install -g /g, 'echo [dry] npm install -g ');
  const file = path.join(dir, 'dry.bat');
  writeFileSync(file, dry, { encoding: 'ascii' });

  const res = run('cmd.exe', ['/c', file], TEMP_ENV);
  const out = res.out;

  check('dry-run: both call lines executed', out.includes('[1] npm: pkg-a -> 1.0.0') && out.includes('[2] npm: pkg-b -> 2.0.0'), out);
  check('dry-run: counters add up', /Success=2\s+Failed=0\s+Total=2/.test(out), out);
  check('dry-run: exit code 0 when nothing failed', res.code === 0, `code=${res.code}`);
  check('dry-run: no "cannot find the batch file" error', !/batch file/i.test(out), out);
}

// ---------------------------------------------------------------- phase 1b
// Dry run with a failing command: the exit code must be 1 (this is what the
// old `if %FAIL% GTR 0` broke - %FAIL% was expanded at parse time = 0).
{
  const real = renderSourceBat([npmPkg({ id: 'pkg-a', latest: '1.0.0' })], 'npm', {
    mode: 'silent',
    timestamp: 'verify',
  });
  const dry = real.replace(/call npm install -g /g, 'cmd.exe /c exit 3 && echo [dry] npm install -g ');
  const file = path.join(dir, 'dry-fail.bat');
  writeFileSync(file, dry, { encoding: 'ascii' });

  const res = run('cmd.exe', ['/c', file], TEMP_ENV);
  check('dry-run: exit code 1 when the command fails', res.code === 1, `code=${res.code}`);
  check('dry-run: failure is counted', /Failed=1\s+Total=1/.test(res.out), res.out);
}

// ---------------------------------------------------------------- phase 2
// Live npm: `call npm ...` must hand control back and keep the script alive.
{
  const where = run('cmd.exe', ['/c', 'where npm']);
  if (where.code !== 0) {
    console.log('skip  live npm (npm not found on PATH)');
  } else {
    const real = renderSourceBat([npmPkg({ id: 'pnpm', latest: '12.23.0' })], 'npm', {
      mode: 'silent',
      timestamp: 'verify',
    });
    const file = path.join(dir, 'live-npm.bat');
    writeFileSync(file, real, { encoding: 'ascii' });

    const res = run('cmd.exe', ['/c', file], TEMP_ENV);
    check('live npm: the script reaches the summary line', /Done\. Success=/.test(res.out), res.out);
    check('live npm: the npm line was echoed', /\[1\] npm: pnpm -> 12\.23\.0/.test(res.out), res.out);
    check('live npm: no "cannot find the batch file" error', !/batch file/i.test(res.out), res.out);
    check('live npm: counters add up', /Success=1\s+Failed=0\s+Total=1/.test(res.out), res.out);
  }
}

// ---------------------------------------------------------------- phase 3
// Temporary log file lifecycle.
//
// The script must CREATE a temporary log file under %TEMP%, WRITE the package
// output into it and REMOVE it again before it exits - on the success path AND
// on the failure path. A probe line injected right before the cleanup proves
// that the log really existed while the script was running.
function tempLifecycle(label, pkg) {
  // The script reads %TEMP%, so pointing it at a directory inside the project
  // keeps the whole verification inside the project (AGENTS.md section 1).
  const tempRoot = path.join(dir, `temp-${label}`);
  mkdirSync(tempRoot, { recursive: true });

  const real = renderSourceBat([pkg], 'npm', {
    mode: 'silent',
    timestamp: 'verify',
  });
  const probe =
    'if exist "!UKLOG!" (echo LOG_EXISTS> "%PROBE%")\r\n';
  const patched = real.replace(
    'del /f /q "%TEMP%\\%UKRUN%_*.log"',
    `${probe}del /f /q "%TEMP%\\%UKRUN%_*.log"`,
  );
  const file = path.join(dir, `temp-${label}.bat`);

  const probeFile = path.join(dir, `probe-${label}.txt`);
  // the probe needs the marker path; inject it as a variable
  const withVars = patched.replace(
    'set "UKRUN=BatchOfUpgrade_',
    `set "PROBE=${probeFile}"\r\nset "UKRUN=BatchOfUpgrade_`,
  );
  writeFileSync(file, withVars, { encoding: 'ascii' });

  const res = run('cmd.exe', ['/c', file], { TEMP: tempRoot, TMP: tempRoot });

  const probeText = existsSync(probeFile) ? readFileSync(probeFile, 'utf8') : '';
  const leftovers = existsSync(tempRoot)
    ? readdirSync(tempRoot).filter((f) => f.endsWith('.log'))
    : [];

  check(
    `${label}: the temporary log file existed while running`,
    probeText.includes('LOG_EXISTS'),
    `probe=${probeText}`,
  );
  check(`${label}: the temporary log file is gone afterwards`, leftovers.length === 0, leftovers.join(','));
  return res;
}

{
  // pnpm@12.23.0 is the version already installed -> the install succeeds.
  const res = tempLifecycle('success', npmPkg({ id: 'pnpm', latest: '12.23.0' }));
  check('temp lifecycle (success): the script succeeded', res.code === 0, `code=${res.code}`);
  check(
    'temp lifecycle (success): counters add up',
    /Success=1\s+Failed=0\s+Total=1/.test(res.out),
    res.out,
  );
}
{
  // a package version that does not exist -> npm fails, the log must exist and
  // its content must be dumped to the console before the log is deleted.
  const res = tempLifecycle('failure', npmPkg({ id: 'probe-pkg', latest: '1.0.0' }));
  check('temp lifecycle (failure): the script reports the failure', res.code === 1, `code=${res.code}`);
  check(
    'temp lifecycle (failure): counters add up',
    /Failed=1\s+Total=1/.test(res.out),
    res.out,
  );
  check(
    'temp lifecycle (failure): the log content was printed before deletion',
    /404|No matching version|notarget|E404/i.test(res.out),
    res.out,
  );
}

rmSync(dir, { recursive: true, force: true });

if (process.exitCode) {
  console.error('\nSCRIPT EXECUTION VERIFY FAILED');
} else {
  console.log(`\nSCRIPT EXECUTION VERIFY OK (${checks.length} checks)`);
}
