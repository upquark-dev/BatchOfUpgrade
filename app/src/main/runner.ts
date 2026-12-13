/**
 * The in-app upgrade runner.
 *
 * The .bat path and this runner derive from the SAME command spec
 * (`commands.ts`), so there is still exactly one definition of "what an
 * upgrade runs" - the argv of the script and the argv of the runner cannot
 * drift apart.
 *
 * Three things are different from the generated script:
 *   * the packages run one after another and their output is streamed into the
 *     UI - nothing is written to disk, no log file, no temporary file at all;
 *   * argv is passed as an ARRAY, so an id containing '!' or '%' is safe here.
 *     The batch transport mangles such ids (the script has to skip them), the
 *     spawn transport does not;
 *   * the failure rule is the same as in the script: an exit code other than 0
 *     is a failure. winget reports a NEGATIVE code when it has no installer
 *     (-1978335212), so "greater than 0" would count a broken upgrade as a
 *     success.
 *
 * The runner never upgrades anything on its own: the main process asks the
 * user for confirmation first and only then starts it.
 */
import { spawn } from 'node:child_process';
import { upgradeArgs } from './commands.js';
import { DEFAULT_LANG, t, type Lang } from './i18n.js';
import { explainPipFailure } from './pipError.js';
import type { Package, SourceKind } from './packages.js';

export type RunMode = 'silent' | 'interactive';

/** One package turned into a command that can be spawned. */
export interface RunItem {
  /** The package key (the renderer refers to packages by it). */
  key: string;
  /** Which source the package came from. */
  kind: SourceKind;
  /** Human readable name for the log. */
  label: string;
  /** The program to start. */
  exe: string;
  /** The arguments - passed as an array, never as a command line string. */
  argv: string[];
  /**
   * npm ships as a .cmd shim, which cannot be spawned directly (Node reports
   * EINVAL) - it needs a shell. winget.exe and python.exe are real programs
   * and must NOT go through a shell.
   */
  shell: boolean;
  /** The command as one line, for the log header. */
  command: string;
  /** pip only: the environment label ("Python 3.15") - used in the explanation. */
  envLabel?: string;
}

/** Everything the renderer learns about a running upgrade. */
export type RunEvent =
  | { type: 'start'; index: number; total: number; key: string; label: string; command: string }
  | { type: 'output'; key: string; stream: 'stdout' | 'stderr'; text: string }
  | {
      type: 'done';
      key: string;
      label: string;
      ok: boolean;
      code: number | null;
      error: string;
      cancelled: boolean;
    }
  | { type: 'summary'; ok: number; failed: number; cancelled: number; total: number };

export interface RunSummary {
  ok: number;
  failed: number;
  cancelled: number;
  total: number;
}

/** The part of a child process the runner uses (a real ChildProcess fits). */
export interface SpawnLike {
  stdout: { on(event: 'data', cb: (chunk: Buffer) => void): unknown };
  stderr: { on(event: 'data', cb: (chunk: Buffer) => void): unknown };
  on(event: 'error', cb: (err: Error) => void): unknown;
  on(event: 'exit', cb: (code: number | null) => void): unknown;
  on(event: 'close', cb: (code: number | null) => void): unknown;
  kill(): unknown;
  /** The process id - used to kill the whole process tree. */
  pid?: number;
}

export type SpawnFn = (
  exe: string,
  argv: string[],
  options: { shell: boolean; windowsHide: boolean },
) => SpawnLike;

const defaultSpawn: SpawnFn = (exe, argv, options) =>
  spawn(exe, argv, { ...options }) as unknown as SpawnLike;

export interface RunOptions {
  /** Called for every event; the renderer turns them into the log panel. */
  onEvent: (event: RunEvent) => void;
  /** Polled before every package: true stops the run. */
  isCancelled?: () => boolean;
  /** Called with the process that is about to run - the main process keeps it so it can be killed. */
  onSpawn?: (child: SpawnLike) => void;
  /** The interface language - the log lines follow it. */
  lang?: Lang;
  /** Injection point for the tests. */
  spawnFn?: SpawnFn;
}

/** The program that starts a package of the given source. */
export function executableFor(pkg: Package): string {
  if (pkg.kind === 'winget') return 'winget';
  if (pkg.kind === 'npm') return 'npm';
  return pkg.envExe || 'python';
}

/**
 * Turn packages into runnable commands.
 *
 * The argv comes from `commands.ts` - the very same spec the .bat is rendered
 * from. Only the mode may differ: the runner always uses the silent spec,
 * because the log panel is not a console and an installer that asks for
 * EULA approval would wait for an answer that cannot be given.
 */
export function buildRunItems(packages: Package[], mode: RunMode = 'silent'): RunItem[] {
  return packages.map((pkg) => {
    const argv = upgradeArgs(pkg.kind, mode, pkg);
    const exe = executableFor(pkg);
    return {
      key: pkg.key,
      kind: pkg.kind,
      label: pkg.name,
      exe,
      argv,
      shell: pkg.kind === 'npm',
      command: [exe, ...argv].join(' '),
      envLabel: pkg.kind === 'pip' ? pkg.detail : undefined,
    };
  });
}

interface OneResult {
  ok: boolean;
  code: number | null;
  error: string;
  cancelled: boolean;
  /** The output of the failed command - used to explain what went wrong. */
  output?: string;
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Split a growing buffer into complete lines; the rest stays for the next chunk. */
function takeLines(buffer: string): { lines: string[]; rest: string } {
  const parts = buffer.split(/\r?\n/);
  const rest = parts.pop() ?? '';
  return { lines: parts, rest };
}

/** Run one command and stream its output line by line. */
function runOne(
  item: RunItem,
  onOutput: (stream: 'stdout' | 'stderr', text: string) => void,
  spawnFn: SpawnFn,
  isCancelled?: () => boolean,
  onSpawn?: (child: SpawnLike) => void,
  lang: Lang = DEFAULT_LANG,
): Promise<OneResult> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (result: OneResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    let child: SpawnLike;
    try {
      child = spawnFn(item.exe, item.argv, { shell: item.shell, windowsHide: true });
    } catch (err) {
      settle({ ok: false, code: null, error: describe(err), cancelled: false });
      return;
    }
    if (onSpawn) onSpawn(child);

    let outBuffer = '';
    let errBuffer = '';
    // The output of a failed run is kept (a bounded tail) so that the failure
    // can be explained in plain language instead of just "exit code 1".
    let collected = '';
    const MAX_COLLECTED = 16 * 1024;
    const pump = (stream: 'stdout' | 'stderr', chunk: Buffer) => {
      if (settled) return;
      const text = chunk.toString('utf8');
      collected += text;
      if (collected.length > MAX_COLLECTED) collected = collected.slice(-MAX_COLLECTED);
      const buffer = stream === 'stdout' ? outBuffer : errBuffer;
      const { lines, rest } = takeLines(buffer + text);
      if (stream === 'stdout') outBuffer = rest;
      else errBuffer = rest;
      for (const line of lines) onOutput(stream, line);
    };

    child.stdout.on('data', (chunk: Buffer) => pump('stdout', chunk));
    child.stderr.on('data', (chunk: Buffer) => pump('stderr', chunk));

    child.on('error', (err: Error) => {
      // A killed process reports an error - that is a cancellation, not a
      // broken upgrade.
      if (isCancelled?.()) {
        settle({ ok: false, code: null, error: t(lang, 'run.canceled'), cancelled: true });
        return;
      }
      settle({ ok: false, code: null, error: describe(err), cancelled: false });
    });

    // The process is gone but its output pipe may still be held open by a
    // grandchild (winget starts the installer as a child). After a stop the
    // run must NOT wait for that pipe.
    child.on('exit', (code: number | null) => {
      if (!isCancelled?.()) return;
      settle({ ok: false, code, error: t(lang, 'run.canceled'), cancelled: true });
    });

    child.on('close', (code: number | null) => {
      // the last line may have no newline
      if (outBuffer) onOutput('stdout', outBuffer);
      if (errBuffer) onOutput('stderr', errBuffer);
      if (isCancelled?.()) {
        settle({ ok: false, code, error: t(lang, 'run.canceled'), cancelled: true });
        return;
      }
      // A negative exit code (winget: no installer available) is a FAILURE.
      const failed = code !== 0;
      settle({
        ok: !failed,
        code,
        error: '',
        cancelled: false,
        output: failed ? collected : undefined,
      });
    });
  });
}

/**
 * The state of a running upgrade.
 *
 * The main process keeps one of these and the judge uses the very same one -
 * "stop" means: remember that the user cancelled and kill the process that is
 * running right now.
 */
export interface RunController {
  /** The user asked to stop. */
  cancelled: boolean;
  /** The process that is running right now. */
  child: SpawnLike | null;
  /** Stop the run: the current process is killed, the rest is not started. */
  cancel(): void;
}

export function createRunController(): RunController {
  return {
    cancelled: false,
    child: null,
    cancel() {
      this.cancelled = true;
      const child = this.child;
      if (!child) return;
      try {
        if (child.pid) {
          // Kill the whole TREE: winget starts the installer as a child
          // process, and killing only winget would leave the installer running
          // (and holding the output pipe open).
          spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          });
        } else {
          child.kill();
        }
      } catch {
        try {
          child.kill();
        } catch {
          /* already gone */
        }
      }
    },
  };
}

/**
 * Run the packages one after another.
 *
 * The run stops when `isCancelled()` returns true: the running process is
 * killed and the remaining packages are reported as cancelled, not as failed.
 */
export async function runItems(items: RunItem[], options: RunOptions): Promise<RunSummary> {
  const spawnFn = options.spawnFn ?? defaultSpawn;
  const lang = options.lang ?? DEFAULT_LANG;
  let ok = 0;
  let failed = 0;
  let cancelled = 0;

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];

    if (options.isCancelled?.()) {
      // every remaining package is reported as cancelled - exactly once
      for (let j = i; j < items.length; j += 1) {
        cancelled += 1;
        options.onEvent({
          type: 'done',
          key: items[j].key,
          label: items[j].label,
          ok: false,
          code: null,
          error: t(lang, 'run.canceledNotExecuted'),
          cancelled: true,
        });
      }
      break;
    }

    options.onEvent({
      type: 'start',
      index: i + 1,
      total: items.length,
      key: item.key,
      label: item.label,
      command: item.command,
    });

    const result = await runOne(
      item,
      (stream, text) => options.onEvent({ type: 'output', key: item.key, stream, text }),
      spawnFn,
      options.isCancelled,
      options.onSpawn,
      lang,
    );

    if (result.cancelled) cancelled += 1;
    else if (result.ok) ok += 1;
    else failed += 1;

    // A failed pip run is explained in plain language. pip's own wording names
    // the missing dependency ("No matching distribution found for onnxruntime
    // (from pymupdf)") but not what the user can do about it - the log panel
    // is the only place where the user sees this, there is no console to read.
    let why = result.error;
    if (!result.cancelled && !result.ok && item.kind === 'pip') {
      why =
        explainPipFailure(result.output ?? '', { pythonLabel: item.envLabel }, lang) ||
        result.error;
    }

    options.onEvent({
      type: 'done',
      key: item.key,
      label: item.label,
      ok: result.ok,
      code: result.code,
      error: why,
      cancelled: result.cancelled,
    });
  }

  const summary: RunSummary = { ok, failed, cancelled, total: items.length };
  options.onEvent({ type: 'summary', ...summary });
  return summary;
}
