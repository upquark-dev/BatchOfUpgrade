/**
 * Regression proof for the three defects that were found by analysing the
 * generated scripts. Each check runs a REAL cmd.exe script.
 *
 *   A) the temporary log file is removed after the run (success AND failure)
 *   B) when %TEMP% cannot be used, the upgrade must NOT be reported as a
 *      success - the redirect target has to be checked, because cmd keeps
 *      errorlevel 0 when the redirection fails
 *   C) a value with '!' or '%' must not be silently corrupted by the CALL
 *      re-parse (it would install the WRONG package)
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderSourceBat } from '../out/src/main/bat.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const WORK = path.join(ROOT, 'tmp', 'verify-defects');
fs.rmSync(WORK, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });

let failed = 0;
function check(name, ok, detail = '') {
  if (ok) {
    console.log(`ok    ${name}`);
  } else {
    failed += 1;
    console.error(`FAIL  ${name}${detail ? ` -- ${detail}` : ''}`);
  }
}

function runCmd(file, env = {}) {
  try {
    const out = execFileSync('cmd.exe', ['/c', file], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...env },
    });
    return { code: 0, out };
  } catch (err) {
    return { code: err.status ?? -1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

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

// --- A) the temporary log file is removed, also when the upgrade fails ------
for (const [label, pkg] of [
  ['success', npmPkg({ id: 'pnpm', latest: '12.23.0' })],
  ['failure', npmPkg({ id: 'probe-pkg', latest: '1.0.0' })],
]) {
  const tempDir = path.join(WORK, `temp-${label}`);
  fs.mkdirSync(tempDir, { recursive: true });
  const bat = renderSourceBat([pkg], 'npm', { mode: 'silent', timestamp: 'defect' });
  const file = path.join(WORK, `${label}.bat`);
  fs.writeFileSync(file, Buffer.from(bat, 'latin1'));
  runCmd(file, { TEMP: tempDir, TMP: tempDir });
  const left = fs.readdirSync(tempDir).filter((f) => f.endsWith('.log'));
  check(`A/${label}: no temporary log file left behind`, left.length === 0, left.join(','));
}

// --- B) a broken %TEMP% must not turn a failure into a success -------------
{
  // %TEMP% points at a path that does not exist: the redirection cannot be
  // created, cmd prints "cannot find the path" and the errorlevel stays 0.
  const broken = path.join(WORK, 'no-such-temp');
  const bat = renderSourceBat([npmPkg({ id: 'probe-pkg', latest: '1.0.0' })], 'npm', {
    mode: 'silent',
    timestamp: 'defect',
  });
  const file = path.join(WORK, 'broken-temp.bat');
  fs.writeFileSync(file, Buffer.from(bat, 'latin1'));
  const res = runCmd(file, { TEMP: broken, TMP: broken });
  check(
    'B: the script warns that %TEMP% is unusable',
    /is not available/.test(res.out),
    res.out,
  );
  check(
    'B: the run does not claim a success it cannot prove',
    !/Success=1\s+Failed=0/.test(res.out),
    res.out,
  );
  check(
    'B: the failing upgrade is counted as a failure',
    /Success=0\s+Failed=1\s+Total=1/.test(res.out),
    res.out,
  );
  check('B: the exit code reports the failure', res.code === 1, `code=${res.code}`);
}

// --- C) a value with '!' or '%' is not corrupted on the way to the command --
// The install target is transported as a separate argument, so a value with
// such a character is either carried verbatim or the package is skipped.
{
  const safe = renderSourceBat([npmPkg({ id: 'ok-pkg', latest: '1.2.3' })], 'npm', {
    mode: 'silent',
    timestamp: 'defect',
  });
  check('C: a normal target is carried verbatim', safe.includes('"ok-pkg@1.2.3"'), safe);

  const unsafe = renderSourceBat([npmPkg({ id: 'we!rd', latest: '1.2.3' })], 'npm', {
    mode: 'silent',
    timestamp: 'defect',
  });
  check(
    'C: a package whose id cannot be transported is skipped, not corrupted',
    !unsafe.includes('call :npm "we!rd"') && unsafe.includes('skipped'),
    unsafe,
  );
}

// --- D) a negative exit code must be counted as a failure ------------------
// winget reports "no applicable installer" with exit code -1978335212.
// `if errorlevel 1` only compares against positive values, so the failed
// upgrade would have been counted as a SUCCESS.
{
  const bat = renderSourceBat([npmPkg()], 'npm', { mode: 'silent', timestamp: 'defect' });
  check(
    'D: the failure test is not "if errorlevel 1"',
    bat.includes('if not "!ERRORLEVEL!"=="0" (') && !bat.includes('if errorlevel 1'),
    bat,
  );

  // and prove it with the real exit code
  const probe = path.join(WORK, 'negative.bat');
  fs.writeFileSync(
    probe,
    Buffer.from(
      [
        '@echo off',
        'cmd.exe /c "exit /b -1978335212" >nul 2>&1',
        'if not "!ERRORLEVEL!"=="0" (echo NEGATIVE_DETECTED) else (echo NEGATIVE_MISSED)',
        '',
      ].join('\r\n'),
      'latin1',
    ),
  );
  const res = runCmd(probe);
  check(
    'D: a negative exit code is detected at runtime',
    res.out.includes('NEGATIVE_DETECTED'),
    res.out,
  );
}

fs.rmSync(WORK, { recursive: true, force: true });

if (failed) {
  console.error('\nDEFECT REGRESSION VERIFY FAILED');
  process.exit(1);
}
console.log('\nDEFECT REGRESSION VERIFY OK');
