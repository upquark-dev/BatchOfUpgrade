/**
 * Upgrade script generation - one script per source.
 *
 * The generated scripts are ASCII-only with CRLF endings so they run identically
 * under any console code page (no Chinese-echo mojibake).
 *
 * Batch pitfalls that shaped the template (all reproduced with real cmd.exe):
 *
 * 1. `%~2` expanded *inside* an `if (...) else (...)` block is substituted at
 *    parse time, so a package name containing ")" (e.g. "Microsoft Visual C++
 *    2005 Redistributable (x64)") closes the block early and BOTH branches run.
 *    Therefore the arguments are first stored into variables and later echoed
 *    with delayed expansion (`!PNAME!`), which is resolved at runtime.
 *
 * 2. `call :sub "value"` re-parses its argument list, so a literal `!` is eaten
 *    by the delayed expansion of the *second* pass and a literal `%` starts a
 *    variable expansion. A value with such a character would arrive corrupted.
 *    Every value that travels through an argument list is therefore checked
 *    (`isLiteralSafe`), and a value that cannot survive the transport is
 *    replaced by a safe equivalent instead of being silently mangled.
 *
 * 3. `echo x > file` - an unescaped `>` is a redirection, not text.
 *
 * 4. The temporary log files live directly in %TEMP% (never next to the
 *    script) and are removed again before the script exits - on the success
 *    AND on the failure path. A file is used instead of a directory so that
 *    no directory has to be created: a redirection into a directory that does
 *    not exist makes cmd print "cannot find the path" and *discard the
 *    command output*, which would lose the reason of a failed upgrade.
 */
import { SECTION_TITLES, type Package, type SourceKind } from './packages.js';
import { SPECS, validateMode, type UpgradeMode } from './commands.js';

/**
 * Make a value safe to embed in double quotes inside a batch CALL argument.
 *
 * Only strip characters that break quoting or line structure; inside double
 * quotes, '&', '(', ')' and ',' are literal and need no caret escaping.
 */
export function batEscape(text: string): string {
  return String(text).replace(/"/g, '').replace(/\r/g, ' ').replace(/\n/g, ' ');
}

/**
 * True when the text can travel through a CALL argument list unchanged.
 *
 * `!` is eaten by the delayed expansion of the CALL re-parse and `%` starts a
 * variable expansion there, so such values would arrive corrupted.
 */
export function isLiteralSafe(text: string): boolean {
  return !/[!%]/.test(String(text ?? ''));
}

/**
 * ASCII-safe display label.
 *
 * The generated script is written as pure ASCII so it runs identically under any
 * console code page. When a package name has non-ASCII characters - or
 * characters that the CALL transport would corrupt - the (ASCII) package ID is
 * used as the human label. The upgrade command itself always targets the ID,
 * so behaviour is unaffected.
 */
export function displayLabel(name: string, id: string): string {
  // eslint-disable-next-line no-control-regex
  if (!/^[\x00-\x7F]*$/.test(name)) return id;
  if (!isLiteralSafe(name)) return id;
  return name;
}

/**
 * The version string as it may be shown and pinned.
 *
 * Returns an empty string when the version contains a character that the CALL
 * transport would corrupt: the upgrade then runs without a version pin
 * (installing the newest version available from the same index - the same
 * result the pin would have produced), instead of pinning a corrupted string.
 */
export function transportableVersion(version: string): string {
  return isLiteralSafe(version) ? version : '';
}

/**
 * The npm install target.
 *
 * `pkg@version` when both parts survive the transport, otherwise just `pkg`
 * (npm then installs the newest published version of the same package).
 * Returns null when even the package name cannot survive the transport - an
 * upgrade with a corrupted name would install the wrong package.
 */
export function npmTarget(pkg: Package): string | null {
  if (!isLiteralSafe(pkg.id)) return null;
  const version = transportableVersion(pkg.latest);
  return version ? `${pkg.id}@${version}` : pkg.id;
}

/**
 * The pip install target.
 *
 * `pkg==version` when the version survives the transport, otherwise just `pkg`
 * (pip then upgrades to the newest version available from the same index).
 * Returns null when the package name itself cannot survive the transport.
 */
export function pipTarget(pkg: Package): string | null {
  if (!isLiteralSafe(pkg.id)) return null;
  const version = transportableVersion(pkg.latest);
  return version ? `${pkg.id}==${version}` : pkg.id;
}

/** Return the single `call :<source> ...` line for a package. */
export function renderCallLine(pkg: Package): string {
  if (pkg.kind === 'winget') {
    // The id is the command target: it must survive the CALL transport, or
    // the wrong package would be upgraded.
    if (!isLiteralSafe(pkg.id)) return '';
    return `call :winget "${batEscape(pkg.id)}" "${batEscape(displayLabel(pkg.name, pkg.id))}"\r\n`;
  }
  if (pkg.kind === 'npm') {
    const target = npmTarget(pkg);
    if (target === null) return '';
    const version = transportableVersion(pkg.latest);
    return `call :npm "${batEscape(pkg.id)}" "${batEscape(version)}" "${batEscape(target)}"\r\n`;
  }
  const exe = batEscape(pkg.envExe || 'python');
  const arg = batEscape(pkg.envArg || '');
  const target = pipTarget(pkg);
  if (target === null) return '';
  const version = transportableVersion(pkg.latest);
  // The PyPI mirror travels as one argument ("-i <url>" or empty).
  const index = pkg.indexUrl ? `-i ${pkg.indexUrl}` : '';
  return (
    `call :pip "${exe}" "${arg}" "${batEscape(pkg.id)}" "${batEscape(version)}" ` +
    `"${batEscape(index)}" "${batEscape(target)}"\r\n`
  );
}

/**
 * The shared success/failure counter block (delayed expansion only).
 *
 * The failure test is `if not "!ERRORLEVEL!"=="0"` and NOT `if errorlevel 1`:
 * winget reports a failure with a NEGATIVE exit code (-1978335212 for
 * "no applicable installer"), and `if errorlevel 1` only compares against
 * positive values - a failed winget upgrade would be counted as a success.
 *
 * On failure the package log is dumped to the console BEFORE the log file is
 * deleted, so the reason is not lost even though the file is deleted at the end
 * of the run. In interactive mode there is no log file at all - the output is
 * on the screen anyway - so the dump is left out.
 */
function countBlock(varName: string, hasLog: boolean): string {
  return [
    'if not "!ERRORLEVEL!"=="0" (\r\n',
    `  echo    [FAIL] !${varName}!\r\n`,
    ...(hasLog ? ['  if exist "!UKLOG!" type "!UKLOG!"\r\n'] : []),
    '  set /a FAIL+=1\r\n',
    ') else (\r\n',
    `  echo    [ OK ] !${varName}!\r\n`,
    '  set /a OK+=1\r\n',
    ')\r\n',
    'echo.\r\n',
  ].join('');
}

/**
 * An echo line that may contain '>' must escape it.
 *
 * `echo [1] npm: pkg -> 1.0.0` would be parsed by cmd as a REDIRECTION
 * (`> 1.0.0`): the message vanishes from the console and a junk file named
 * "1.0.0" is created instead. `^>` prints a literal '>'.
 */
function echoLine(text: string): string {
  return `echo ${text.replace(/>/g, '^>')}\r\n`;
}

/**
 * One :source subroutine, paren-safe (arguments are expanded with !VAR!).
 *
 * In silent mode the command output is redirected into a per-package log file
 * inside %TEMP%, so a long upgrade does not flood the console. Interactive mode
 * keeps the output on the screen: redirecting it would break any prompt the
 * installer shows (EULA / restart questions).
 */
function subroutine(kind: SourceKind, mode: UpgradeMode): string {
  const cmd = SPECS[kind][mode].batch;
  const silent = mode === 'silent';
  // The log name is built from the running counter so every package gets its
  // own file. In interactive mode no file is written at all (the output stays
  // on the screen), so the log setup is left out entirely.
  //
  // When %TEMP% is unusable the log target falls back to NUL: a redirection to
  // a path whose directory does not exist makes cmd SKIP the command entirely
  // and still report errorlevel 0 - the upgrade would never run and would be
  // counted as a success. NUL keeps the real errorlevel of the command.
  const logSetup = silent
    ? 'set "UKLOG=%TEMP%\\%UKRUN%_!TOTAL!.log"\r\n' +
      'if "!UKTMPOK!"=="0" set "UKLOG=NUL"\r\n'
    : '';
  const redirect = silent ? ' > "!UKLOG!" 2>&1' : '';
  if (kind === 'winget') {
    return [
      ':winget\r\n',
      'set /a TOTAL+=1\r\n',
      'set "PID=%~1"\r\n',
      'set "PNAME=%~2"\r\n',
      'echo [!TOTAL!] winget: !PNAME!  (id=!PID!)\r\n',
      logSetup,
      `${cmd}${redirect}\r\n`,
      countBlock('PNAME', silent),
      'goto :eof\r\n',
    ].join('');
  }
  if (kind === 'npm') {
    return [
      ':npm\r\n',
      'set /a TOTAL+=1\r\n',
      'set "NPKG=%~1"\r\n',
      'set "NVER=%~2"\r\n',
      'set "NSPEC=%~3"\r\n',
      echoLine('[!TOTAL!] npm: !NPKG! -> !NVER!'),
      logSetup,
      `${cmd}${redirect}\r\n`,
      countBlock('NPKG', silent),
      'goto :eof\r\n',
    ].join('');
  }
  return [
    ':pip\r\n',
    'set /a TOTAL+=1\r\n',
    'set "PYEXE=%~1"\r\n',
    'set "PYARG=%~2"\r\n',
    'set "PPKG=%~3"\r\n',
    'set "PVER=%~4"\r\n',
    'set "PINDEX=%~5"\r\n',
    'set "PSPEC=%~6"\r\n',
    'set "PVERD=!PVER!"\r\n',
    'if not defined PVERD set "PVERD=(newest available)"\r\n',
    echoLine('[!TOTAL!] pip: !PPKG! -> !PVERD!  (!PYEXE! !PYARG! !PINDEX!)'),
    logSetup,
    `${cmd}${redirect}\r\n`,
    countBlock('PPKG', silent),
    'goto :eof\r\n',
  ].join('');
}

/** Return the script content for ONE source (its packages only). */
export function renderSourceBat(
  packages: Package[],
  kind: SourceKind,
  opts: { mode?: string; timestamp?: string } = {},
): string {
  const mode = validateMode(opts.mode ?? 'silent');
  const ts = opts.timestamp ?? new Date().toISOString().replace('T', ' ').slice(0, 19);
  const silent = mode === 'silent';

  let out = '';
  out += '@echo off\r\n';
  out += 'REM Generated by BatchOfUpgrade on ' + ts + '\r\n';
  out += 'REM ' + SECTION_TITLES[kind] + ' upgrade (mode: ' + mode + ')\r\n';
  out += 'setlocal enabledelayedexpansion\r\n';
  if (silent) {
    // Temporary log files. They live in %TEMP% (never next to the script) and
    // are deleted again before the script exits - on the success AND on the
    // failure path. A FILE is used instead of a directory on purpose: a
    // redirection into a directory that does not exist makes cmd discard the
    // command output, which would lose the reason of a failed upgrade.
    out += 'set "UKRUN=BatchOfUpgrade_%RANDOM%%RANDOM%"\r\n';
    out += 'set "UKTMPOK=1"\r\n';
    out += 'if not exist "%TEMP%\\" set "UKTMPOK=0"\r\n';
    out += 'if "!UKTMPOK!"=="0" echo   [WARN] %TEMP% is not available - upgrade output is not captured\r\n';
  }
  out += 'set /a OK=0\r\n';
  out += 'set /a FAIL=0\r\n';
  out += 'set /a TOTAL=0\r\n';
  out += 'echo ==================================================\r\n';
  out += 'echo  BatchOfUpgrade - ' + SECTION_TITLES[kind] + ' upgrade (' + mode + ')\r\n';
  out += 'echo ==================================================\r\n';
  out += 'echo.\r\n';
  out += 'echo ---- ' + SECTION_TITLES[kind] + ' ----\r\n';
  let skipped = 0;
  for (const pkg of packages) {
    const line = renderCallLine(pkg);
    if (!line) {
      skipped += 1;
      continue;
    }
    out += line;
  }
  if (skipped > 0) {
    out += 'REM ' + skipped + ' package(s) skipped: the id contains characters cmd.exe cannot transport\r\n';
  }
  out += 'echo.\r\n';
  out += 'echo ==================================================\r\n';
  out += 'echo  Done. Success=!OK!  Failed=!FAIL!  Total=!TOTAL!\r\n';
  out += 'echo ==================================================\r\n';
  if (silent) {
    // Cleanup runs BEFORE the exit-code decision, so the log files are removed
    // even when some upgrades failed.
    out += 'del /f /q "%TEMP%\\%UKRUN%_*.log" >nul 2>&1\r\n';
    // A leftover is reported with its path instead of being hidden: a locked
    // file (e.g. a scanner still holding the log open) is the usual reason.
    out += 'if exist "%TEMP%\\%UKRUN%_*.log" echo   [WARN] temporary log files not removed: %TEMP%\\%UKRUN%_*.log\r\n';
  }
  // Delayed expansion (!FAIL!) - a plain %FAIL% is expanded at parse time,
  // i.e. before the subroutines ran, so it would always read 0 and the script
  // would exit 0 even when some upgrades failed.
  out += 'if !FAIL! GTR 0 exit /b 1\r\n';
  out += 'exit /b 0\r\n';
  out += '\r\n';
  out += subroutine(kind, mode);
  return out;
}

/** Throw when the content contains a character outside the ASCII range. */
export function assertAscii(content: string): void {
  for (let i = 0; i < content.length; i += 1) {
    if (content.charCodeAt(i) > 0x7f) {
      throw new Error(`generated .bat must be pure ASCII (bad char at ${i})`);
    }
  }
}
