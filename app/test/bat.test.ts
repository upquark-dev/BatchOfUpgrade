/**
 * Deterministic validation of the generated upgrade scripts (one per source) and
 * of the command spec they share.
 *
 * Run from the project root:  cd app && npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertAscii,
  batEscape,
  displayLabel,
  isLiteralSafe,
  npmTarget,
  pipTarget,
  renderCallLine,
  renderSourceBat,
  transportableVersion,
} from '../src/main/bat.js';
import { upgradeArgs, upgradeSpec, validateMode } from '../src/main/commands.js';
import type { Package } from '../src/main/packages.js';

const winget = (over: Partial<Package> = {}): Package => ({
  kind: 'winget',
  key: 'winget:Apple.Bonjour',
  id: 'Apple.Bonjour',
  name: 'Bonjour',
  current: '3.0.0.10',
  latest: '3.1.0.1',
  detail: 'winget',
  ...over,
});

const npmPkg = (over: Partial<Package> = {}): Package => ({
  kind: 'npm',
  key: 'npm:typescript',
  id: 'typescript',
  name: 'typescript',
  current: '5.8.0',
  latest: '5.9.3',
  detail: 'global',
  ...over,
});

const pipPkg = (over: Partial<Package> = {}): Package => ({
  kind: 'pip',
  key: 'pip:py-3.15::pytest',
  id: 'pytest',
  name: 'pytest',
  current: '8.4.2',
  latest: '9.2.0',
  detail: 'Python 3.15',
  env: 'py-3.15',
  envExe: 'py',
  envArg: '-3.15',
  ...over,
});

test('one call line per package', () => {
  const bat = renderSourceBat([winget(), winget({ key: 'winget:B.B', id: 'B.B' })], 'winget', {
    mode: 'silent',
  });
  assert.ok(bat.includes('call :winget "Apple.Bonjour" "Bonjour"\r\n'));
  assert.ok(bat.includes('call :winget "B.B" "Bonjour"\r\n'));
  assert.equal(bat.split('call :winget').length - 1, 2);
});

test('the npm script calls the npm subroutine', () => {
  const bat = renderSourceBat([npmPkg()], 'npm', { mode: 'silent' });
  assert.ok(bat.includes('call :npm "typescript" "5.9.3" "typescript@5.9.3"\r\n'));
  assert.ok(bat.includes(':npm\r\n'));
  assert.ok(!bat.includes(':winget\r\n'));
  assert.ok(!bat.includes(':pip\r\n'));
});

test('the pip script calls the pip subroutine with the interpreter', () => {
  const bat = renderSourceBat([pipPkg()], 'pip', { mode: 'silent' });
  assert.ok(bat.includes('call :pip "py" "-3.15" "pytest" "9.2.0" "" "pytest==9.2.0"\r\n'));
  assert.ok(bat.includes(':pip\r\n'));
  assert.ok(!bat.includes(':winget\r\n'));
  assert.ok(!bat.includes(':npm\r\n'));
});

test('the header names the source and the count', () => {
  const bat = renderSourceBat([winget(), winget({ key: 'winget:B.B', id: 'B.B' })], 'winget', {
    mode: 'silent',
  });
  assert.ok(bat.includes('REM winget upgrade (mode: silent)'));
  assert.ok(bat.includes('echo  BatchOfUpgrade - winget upgrade (silent)'));
});

test('the script is pure ASCII and uses CRLF only', () => {
  const bat = renderSourceBat(
    [winget({ name: '剪映专业版', id: 'ByteDance.JianyingPro' }), npmPkg(), pipPkg()],
    'winget',
  );
  assertAscii(bat);
  for (let i = 0; i < bat.length; i += 1) {
    if (bat[i] === '\n') assert.equal(bat[i - 1], '\r', `lone LF at ${i}`);
  }
});

test('a non-ASCII name falls back to the ASCII package id as label', () => {
  const line = renderCallLine(winget({ name: '剪映专业版', id: 'ByteDance.JianyingPro' }));
  assert.equal(line, 'call :winget "ByteDance.JianyingPro" "ByteDance.JianyingPro"\r\n');
  assert.equal(displayLabel('剪映专业版', 'ByteDance.JianyingPro'), 'ByteDance.JianyingPro');
  assert.equal(displayLabel('Typora', 'appmakes.Typora'), 'Typora');
});

test('quotes and line breaks are stripped from embedded values', () => {
  assert.equal(batEscape('a"b'), 'ab');
  assert.equal(batEscape('a\r\nb'), 'a  b');
});

test('the subroutine is paren-safe: arguments use !VAR!, not %~n', () => {
  const bat = renderSourceBat(
    [winget({ name: 'Microsoft Visual C++ 2005 Redistributable (x64)' })],
    'winget',
  );
  assert.ok(bat.includes('set "PID=%~1"\r\n'));
  assert.ok(bat.includes('set "PNAME=%~2"\r\n'));
  assert.ok(bat.includes('echo    [FAIL] !PNAME!'));
  assert.ok(bat.includes('echo    [ OK ] !PNAME!'));
  // no argument placeholder may be expanded inside an if/else block
  const blocks = bat.match(/if not "!ERRORLEVEL!"=="0" \([\s\S]*?\)\r\n/g) ?? [];
  assert.equal(blocks.length, 1, 'one count block expected');
  for (const block of blocks) {
    assert.ok(!block.includes('%~'), `block must not expand %~n: ${block}`);
  }
});

test('the failure test catches a negative exit code', () => {
  // winget reports "no applicable installer" with exit code -1978335212.
  // `if errorlevel 1` only compares against positive values, so a failed
  // winget upgrade would be counted as a success.
  const bat = renderSourceBat([winget()], 'winget', { mode: 'silent' });
  assert.ok(bat.includes('if not "!ERRORLEVEL!"=="0" ('));
  assert.ok(!bat.includes('if errorlevel 1'));
});

test('the pip subroutine keeps the launcher argument out of the quoting', () => {
  const bat = renderSourceBat([pipPkg()], 'pip');
  assert.ok(bat.includes('set "PYEXE=%~1"\r\n'));
  assert.ok(bat.includes('set "PYARG=%~2"\r\n'));
  assert.ok(bat.includes('set "PPKG=%~3"\r\n'));
  assert.ok(bat.includes('set "PVER=%~4"\r\n'));
  assert.ok(bat.includes('set "PINDEX=%~5"\r\n'));
  assert.ok(bat.includes('set "PSPEC=%~6"\r\n'));
  assert.ok(bat.includes('"!PYEXE!" !PYARG! -m pip install -U "!PSPEC!" !PINDEX!'));
});

test('the PyPI mirror is passed as one argument and lands in the command', () => {
  const withMirror = renderSourceBat(
    [pipPkg({ indexUrl: 'https://pypi.tuna.tsinghua.edu.cn/simple/' })],
    'pip',
  );
  assert.ok(
    withMirror.includes(
      'call :pip "py" "-3.15" "pytest" "9.2.0" "-i https://pypi.tuna.tsinghua.edu.cn/simple/" "pytest==9.2.0"\r\n',
    ),
  );
  const without = renderSourceBat([pipPkg()], 'pip');
  assert.ok(without.includes('call :pip "py" "-3.15" "pytest" "9.2.0" "" "pytest==9.2.0"\r\n'));
});

test('the footer carries the counters', () => {
  const bat = renderSourceBat([winget()], 'winget');
  assert.ok(bat.includes('echo  Done. Success=!OK!  Failed=!FAIL!  Total=!TOTAL!'));
  assert.ok(bat.includes('if !FAIL! GTR 0 exit /b 1\r\n'));
  assert.ok(bat.includes('exit /b 0\r\n'));
  // %FAIL% would be expanded at parse time (always 0) -> a failing script
  // would still exit 0. The delayed form is mandatory.
  assert.ok(!bat.includes('%FAIL%'));
});

test('silent and interactive differ per source', () => {
  const silent = renderSourceBat([winget()], 'winget', { mode: 'silent' });
  const interactive = renderSourceBat([winget()], 'winget', { mode: 'interactive' });
  assert.ok(silent.includes('--silent --disable-interactivity'));
  assert.ok(interactive.includes('winget upgrade --id "!PID!" --exact --accept-package-agreements'));
  assert.ok(!interactive.includes('--silent'));

  const npmSilent = renderSourceBat([npmPkg()], 'npm', { mode: 'silent' });
  const npmInteractive = renderSourceBat([npmPkg()], 'npm', { mode: 'interactive' });
  assert.ok(npmSilent.includes('call npm install -g "!NSPEC!" --loglevel=error --no-fund --no-audit'));
  assert.ok(npmInteractive.includes('call npm install -g "!NSPEC!" --no-fund --no-audit'));

  const pipSilent = renderSourceBat([pipPkg()], 'pip', { mode: 'silent' });
  const pipInteractive = renderSourceBat([pipPkg()], 'pip', { mode: 'interactive' });
  assert.ok(pipSilent.includes('-m pip install -U "!PSPEC!" !PINDEX! -q'));
  assert.ok(pipInteractive.includes('"!PYEXE!" !PYARG! -m pip install -U "!PSPEC!" !PINDEX!'));
  assert.ok(!pipInteractive.includes('-q'));
});

test('npm is invoked through `call` because npm.cmd is a batch shim', () => {
  // Running a .cmd from another .cmd without `call` never returns control:
  // the rest of the script is skipped and cmd reports
  // "cannot find the batch file - npm". winget.exe / python.exe are real
  // executables and must not be prefixed with `call`.
  const npmSilent = renderSourceBat([npmPkg()], 'npm', { mode: 'silent' });
  assert.ok(npmSilent.includes('\r\ncall npm install -g '));
  assert.ok(!npmSilent.includes('\r\nnpm install -g '));

  const wingetBat = renderSourceBat([winget()], 'winget');
  assert.ok(wingetBat.includes('\r\nwinget upgrade --id "!PID!"'));
  assert.ok(!wingetBat.includes('\r\ncall winget '));

  const pipBat = renderSourceBat([pipPkg()], 'pip');
  assert.ok(!pipBat.includes('\r\ncall "'));
});

test('an arrow in an echo line is escaped so cmd does not redirect it', () => {
  // `echo [1] npm: pkg -> 1.0.0` would be parsed as a redirection
  // (`> 1.0.0`): the message disappears from the console and a junk file
  // named "1.0.0" is created in the working directory.
  const npmBat = renderSourceBat([npmPkg()], 'npm');
  assert.ok(npmBat.includes('echo [!TOTAL!] npm: !NPKG! -^> !NVER!\r\n'));

  const pipBat = renderSourceBat([pipPkg()], 'pip');
  assert.ok(pipBat.includes('echo [!TOTAL!] pip: !PPKG! -^> !PVERD!'));

  // No unescaped '>' may remain in any echo line.
  for (const line of npmBat.split('\r\n')) {
    if (line.startsWith('echo')) {
      const body = line.slice(4).split('^>').join('');
      assert.ok(!body.includes('>'), `unescaped '>' in: ${line}`);
    }
  }
});

test('the command spec is the single source for both the script and in-app execution', () => {
  assert.ok(upgradeSpec('winget', 'silent').batch.includes('--id "!PID!"'));
  assert.deepEqual(upgradeArgs('winget', 'silent', winget()), [
    'upgrade',
    '--id',
    'Apple.Bonjour',
    '--exact',
    '--silent',
    '--disable-interactivity',
    '--accept-package-agreements',
    '--accept-source-agreements',
  ]);
  assert.deepEqual(upgradeArgs('npm', 'silent', npmPkg()), [
    'install',
    '-g',
    'typescript@5.9.3',
    '--loglevel=error',
    '--no-fund',
    '--no-audit',
  ]);
  assert.deepEqual(upgradeArgs('pip', 'silent', pipPkg()), [
    '-3.15',
    '-m',
    'pip',
    'install',
    '-U',
    'pytest==9.2.0',
    '-q',
    '--disable-pip-version-check',
  ]);
  assert.deepEqual(
    upgradeArgs(
      'pip',
      'silent',
      pipPkg({ indexUrl: 'https://mirrors.aliyun.com/pypi/simple/' }),
    ),
    [
      '-3.15',
      '-m',
      'pip',
      'install',
      '-U',
      'pytest==9.2.0',
      '-i',
      'https://mirrors.aliyun.com/pypi/simple/',
      '-q',
      '--disable-pip-version-check',
    ],
  );
});

test('an unknown mode is rejected', () => {
  assert.throws(() => validateMode('turbo'), /unknown upgrade mode/);
  assert.equal(validateMode('silent'), 'silent');
});

test('the script creates temporary log files and removes them again', () => {
  for (const kind of ['winget', 'npm', 'pip'] as const) {
    const bat = renderSourceBat([npmPkg()], kind, { mode: 'silent' });
    // the log files live under %TEMP%, not next to the script
    assert.ok(
      bat.includes('set "UKRUN=BatchOfUpgrade_%RANDOM%%RANDOM%"\r\n'),
      `${kind}: missing UKRUN`,
    );
    // A FILE is used, not a directory: a redirection into a missing directory
    // makes cmd discard the command output (the reason of a failure would be
    // lost) while the errorlevel stays 0 (a false success).
    assert.ok(!bat.includes('mkdir'), `${kind}: must not create a directory`);
    assert.ok(
      bat.includes('set "UKLOG=%TEMP%\\%UKRUN%_!TOTAL!.log"\r\n'),
      `${kind}: missing UKLOG`,
    );
    // cleanup must run BEFORE the exit-code decision so it also happens when
    // some upgrades failed
    const cleanup = bat.indexOf('del /f /q "%TEMP%\\%UKRUN%_*.log"');
    const exitCheck = bat.indexOf('if !FAIL! GTR 0 exit /b 1');
    assert.ok(cleanup > 0, `${kind}: the temporary log files are never removed`);
    assert.ok(cleanup < exitCheck, `${kind}: cleanup runs after the exit decision`);
  }
});

test('a leftover log file is reported instead of being hidden', () => {
  // A locked log file cannot be deleted; the user must be told about it,
  // otherwise the file stays behind unnoticed.
  const bat = renderSourceBat([npmPkg()], 'npm', { mode: 'silent' });
  assert.ok(bat.includes('if exist "%TEMP%\\%UKRUN%_*.log" echo   [WARN]'));
});

test('the script checks that %TEMP% is usable before it redirects into it', () => {
  const bat = renderSourceBat([npmPkg()], 'npm', { mode: 'silent' });
  assert.ok(bat.includes('if not exist "%TEMP%\\" set "UKTMPOK=0"\r\n'));
  assert.ok(bat.includes('[WARN] %TEMP% is not available'));
});

test('silent mode writes each package log into %TEMP%', () => {
  const npmBat = renderSourceBat([npmPkg()], 'npm', { mode: 'silent' });
  assert.ok(npmBat.includes('set "UKLOG=%TEMP%\\%UKRUN%_!TOTAL!.log"\r\n'));
  assert.ok(npmBat.includes(' > "!UKLOG!" 2>&1'));

  const wingetBat = renderSourceBat([winget()], 'winget', { mode: 'silent' });
  assert.ok(wingetBat.includes('set "UKLOG=%TEMP%\\%UKRUN%_!TOTAL!.log"\r\n'));
  assert.ok(wingetBat.includes(' > "!UKLOG!" 2>&1'));

  const pipBat = renderSourceBat([pipPkg()], 'pip', { mode: 'silent' });
  assert.ok(pipBat.includes('set "UKLOG=%TEMP%\\%UKRUN%_!TOTAL!.log"\r\n'));
  assert.ok(pipBat.includes(' > "!UKLOG!" 2>&1'));
});

test('interactive mode keeps the output on the screen (no redirection)', () => {
  // Redirecting the output would break any prompt the installer shows
  // (EULA / restart questions) - the user could not answer it.
  const npmBat = renderSourceBat([npmPkg()], 'npm', { mode: 'interactive' });
  assert.ok(!npmBat.includes('> "!UKLOG!"'));
  const wingetBat = renderSourceBat([winget()], 'winget', { mode: 'interactive' });
  assert.ok(!wingetBat.includes('> "!UKLOG!"'));
  const pipBat = renderSourceBat([pipPkg()], 'pip', { mode: 'interactive' });
  assert.ok(!pipBat.includes('> "!UKLOG!"'));
  // interactive mode must not create any temporary file at all
  assert.ok(!npmBat.includes('UKRUN'));
  assert.ok(!npmBat.includes('UKLOG'));
});

test('a failure dumps the package log to the console before it is deleted', () => {
  const bat = renderSourceBat([npmPkg()], 'npm', { mode: 'silent' });
  assert.ok(bat.includes('  if exist "!UKLOG!" type "!UKLOG!"\r\n'));
});

// ---------------------------------------------------------------------------
// Regression guards for the CALL transport.
//
// `call :sub "value"` re-parses its argument list, so a literal `!` is eaten
// by the delayed expansion of the second pass and a literal `%` starts a
// variable expansion. A value with such a character would arrive corrupted -
// for a package id that means the WRONG package gets installed.
// ---------------------------------------------------------------------------

test('a value with a ! or % is not literal-safe', () => {
  assert.equal(isLiteralSafe('plain'), true);
  assert.equal(isLiteralSafe('@scope/pkg@1.2.3'), true);
  assert.equal(isLiteralSafe('certifi==26.4'), true);
  assert.equal(isLiteralSafe('Hello!World'), false);
  assert.equal(isLiteralSafe('100% CPU'), false);
});

test('a display label that cmd would corrupt falls back to the package id', () => {
  assert.equal(displayLabel('Typora', 'appmakes.Typora'), 'Typora');
  assert.equal(displayLabel('Hello!World', 'Some.Id'), 'Some.Id');
  assert.equal(displayLabel('100% CPU', 'Some.Id'), 'Some.Id');
  assert.equal(displayLabel('剪映专业版', 'ByteDance.JianyingPro'), 'ByteDance.JianyingPro');
});

test('a version cmd would corrupt is not pinned, so the newest version is used', () => {
  // `1!2.0` would arrive as `12.0` - a version that does not exist.
  assert.equal(transportableVersion('9.2.0'), '9.2.0');
  assert.equal(transportableVersion('1!2.0'), '');
  assert.equal(npmTarget(npmPkg({ latest: '1!2.0' })), 'typescript');
  assert.equal(pipTarget(pipPkg({ latest: '1!2.0' })), 'pytest');
});

test('a package id cmd cannot transport is skipped, never installed corrupted', () => {
  assert.equal(npmTarget(npmPkg({ id: 'we!rd' })), null);
  assert.equal(pipTarget(pipPkg({ id: 'we!rd' })), null);
  // the winget id is always used as the command target
  assert.equal(renderCallLine(winget({ id: 'we!rd' })), '');
  assert.ok(renderCallLine(winget({ id: 'ok.Id' })).includes('"ok.Id"'));
});

test('the script reports the packages it had to skip', () => {
  const bat = renderSourceBat([npmPkg(), npmPkg({ key: 'npm:we!rd', id: 'we!rd' })], 'npm', {
    mode: 'silent',
  });
  assert.ok(bat.includes('REM 1 package(s) skipped'));
  assert.ok(!bat.includes('call :npm "we!rd"'));
});
