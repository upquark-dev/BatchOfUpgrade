/**
 * Python source: find every Python interpreter on this machine, then list the
 * outdated pip packages of the environments the user selects.
 *
 * The green build carries no Python of its own, so the interpreter always comes
 * from the machine. Detection order:
 *   1. the Windows launcher `py -0p` (lists every registered interpreter)
 *   2. `python` / `python3` on PATH
 *   3. the per-user install directory (%LOCALAPPDATA%\Programs\Python\Python3*)
 *
 * For the generated .bat we prefer a *command form* over the absolute path:
 * `py -3.15` or `py -V:Company\Tag`. Absolute paths are machine specific, so
 * they are only the last resort - see AGENTS.md section 1.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_LANG, t, type Lang } from './i18n.js';
import type { Package, PythonEnv } from './packages.js';

interface Capture {
  code: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

function runCapture(cmd: string, args: string[]): Promise<Capture> {
  const needsShell = /\.(cmd|bat)$/i.test(cmd);
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { windowsHide: true, shell: needsShell });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout?.on('data', (d: Buffer) => out.push(d));
    child.stderr?.on('data', (d: Buffer) => err.push(d));
    child.on('error', (error: Error) => {
      resolve({ code: null, stdout: '', stderr: '', error });
    });
    child.on('close', (code) => {
      resolve({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      });
    });
  });
}

/**
 * How the Windows launcher selects an interpreter.
 *
 * Tags come in two shapes:
 *   "3.15[-64]"              -> a plain version, selected with `py -3.15`
 *   "Astral\CPython3.12.14" -> a company tag, selected with `py -V:<tag>`
 */
export function launcherSwitch(tag: string): { exe: string; arg: string } {
  const value = String(tag || '').trim();
  const plain = value.match(/^(\d+(?:\.\d+)*)/);
  if (plain) return { exe: 'py', arg: `-${plain[1]}` };
  return { exe: 'py', arg: `-V:${value}` };
}

/** Parse `py -0p` output into { tag, executable } pairs. */
export function parsePyList(text: string): Array<{ tag: string; executable: string }> {
  const out: Array<{ tag: string; executable: string }> = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('-V:')) continue;
    // "  -V:3.15[-64] *   C:\Python315\python.exe"
    // The marker column ('*' for the default interpreter) is optional and the
    // path may contain spaces, so the path is "everything after the tag".
    const match = line.match(/^-V:(\S+)\s+(?:\*\s+)?(.*)$/);
    if (!match) continue;
    const executable = match[2].trim();
    if (!executable) continue;
    out.push({ tag: match[1], executable });
  }
  return out;
}

/** Per-user Python install directories (%LOCALAPPDATA%\Programs\Python\Python3xx). */
function pythonInstallDirs(): string[] {
  const local = process.env.LOCALAPPDATA;
  if (!local) return [];
  const base = path.join(local, 'Programs', 'Python');
  const dirs: string[] = [];
  try {
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (entry.isDirectory() && /^Python3\d+$/.test(entry.name)) {
        dirs.push(path.join(base, entry.name));
      }
    }
  } catch {
    /* directory does not exist - fine */
  }
  return dirs;
}

/** The version string of an interpreter, or '' when it cannot be started. */
async function versionOf(exe: string, arg: string): Promise<string> {
  const args = arg ? [arg] : [];
  args.push('-c', 'import sys; print(sys.version.split()[0])');
  const res = await runCapture(exe, args);
  if (res.error) return '';
  return res.stdout.trim();
}

/** Discover every Python interpreter on this machine. */
export async function findPythons(): Promise<PythonEnv[]> {
  const envs: PythonEnv[] = [];
  const seen = new Set<string>();

  const add = (env: PythonEnv) => {
    const key = env.executable.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    envs.push(env);
  };

  // 1. the Windows launcher knows every registered interpreter
  const launcher = await runCapture('py', ['-0p']);
  if (!launcher.error) {
    for (const { tag, executable } of parsePyList(launcher.stdout)) {
      const sw = launcherSwitch(tag);
      const version = await versionOf(sw.exe, sw.arg);
      add({
        id: `py-${tag}`,
        label: version ? `Python ${version}` : `Python ${tag}`,
        executable,
        exe: sw.exe,
        arg: sw.arg,
      });
    }
  }

  // 2. whatever is on PATH
  for (const name of ['python', 'python3']) {
    const res = await runCapture(name, ['-c', 'import sys; print(sys.executable)']);
    if (res.error) continue;
    const executable = res.stdout.trim();
    if (!executable) continue;
    const version = await versionOf(name, '');
    add({
      id: name,
      label: version ? `Python ${version}` : name === 'python' ? 'Python (PATH)' : 'Python3 (PATH)',
      executable,
      exe: name,
      arg: '',
    });
  }

  // 3. the per-user install directory (covers installs without a launcher entry)
  for (const dir of pythonInstallDirs()) {
    const executable = path.join(dir, 'python.exe');
    try {
      if (!fs.existsSync(executable)) continue;
    } catch {
      continue;
    }
    const version = await versionOf(executable, '');
    add({
      id: executable,
      label: version ? `Python ${version}` : path.basename(dir),
      executable,
      exe: 'python',
      arg: '',
    });
  }

  return envs;
}

/**
 * Parse `pip list --outdated --format=json`
 * (an array of {name, version, latest_version}).
 */
export function parsePipOutdated(text: string, env: PythonEnv, indexUrl = ''): Package[] {
  const trimmed = (text || '').trim();
  if (!trimmed) return [];
  const data: unknown = JSON.parse(trimmed);
  if (!Array.isArray(data)) return [];

  const packages: Package[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    const name = typeof row.name === 'string' ? row.name : '';
    if (!name) continue;
    const latest = typeof row.latest_version === 'string' ? row.latest_version : '';
    if (!latest) continue;
    packages.push({
      kind: 'pip',
      key: `pip:${env.id}::${name}`,
      id: name,
      name,
      current: typeof row.version === 'string' ? row.version : '?',
      latest,
      detail: env.label,
      env: env.id,
      envExe: env.exe,
      envArg: env.arg,
      indexUrl,
    });
  }
  return packages;
}

/** List the outdated pip packages of one environment (via the given index). */
export async function detectPip(
  env: PythonEnv,
  indexUrl = '',
  lang: Lang = DEFAULT_LANG,
): Promise<{ packages: Package[]; error?: string }> {
  const args = env.arg ? [env.arg] : [];
  args.push('-m', 'pip', 'list', '--outdated', '--format=json');
  // Scan through the same index the install will use, so "latest" matches.
  if (indexUrl) args.push('-i', indexUrl);
  const res = await runCapture(env.exe, args);
  if (res.error) {
    return {
      packages: [],
      error: t(lang, 'pip.err.cannotRun', {
        exe: env.exe,
        arg: env.arg,
        error: res.error.message,
      }),
    };
  }
  if (res.code !== 0) {
    return {
      packages: [],
      error: t(lang, 'pip.err.listFailed', {
        code: String(res.code),
        output: res.stderr.trim() || t(lang, 'pip.err.noOutput'),
      }),
    };
  }
  try {
    return { packages: parsePipOutdated(res.stdout, env, indexUrl) };
  } catch (err) {
    const detail = res.stderr.trim() || (err instanceof Error ? err.message : String(err));
    return { packages: [], error: t(lang, 'pip.err.parseFailed', { detail }) };
  }
}
