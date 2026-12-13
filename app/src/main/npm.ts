/**
 * npm source: find the npm executable and list outdated GLOBAL packages.
 *
 * Three Windows specifics this module has to deal with:
 *   * The `npm` on PATH is often `npm.ps1`, which only works inside PowerShell.
 *     We therefore look for `npm.cmd` / `npm.exe` / `npm.bat` first.
 *   * A `.cmd` shim cannot be spawned directly (Node reports `spawn EINVAL`),
 *     it needs a shell.
 *   * `npm outdated` exits with code 1 when outdated packages exist. That is
 *     the normal case, not an error - we only fail when stdout is not JSON.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_LANG, t, type Lang } from './i18n.js';
import type { Package } from './packages.js';

interface Capture {
  code: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

function runNpm(args: string[]): Promise<Capture> {
  // npm.cmd is a batch shim: it only runs through cmd.exe. The command must NOT
  // contain the absolute path - cmd.exe splits it at the first space
  // ("C:\Program Files\nodejs\npm.cmd" -> 'C:\Program' is not recognized).
  // The plain name is resolved through PATH / PATHEXT, which is what the
  // availability check (findNpm) verified anyway.
  const commandLine = ['npm', ...args].join(' ');
  return new Promise((resolve) => {
    const child = spawn(commandLine, { windowsHide: true, shell: true });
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

/** Locate the npm executable, preferring the command-line shims over npm.ps1. */
export function findNpm(): string | null {
  const names = ['npm.cmd', 'npm.exe', 'npm.bat', 'npm'];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
      } catch {
        /* unreadable PATH entry - skip */
      }
    }
  }
  return null;
}

/**
 * Parse `npm outdated --global --json`.
 *
 * The output is an object keyed by package name; each value carries the
 * installed version and the versions the registry offers.
 */
export function parseNpmOutdated(text: string): Package[] {
  const trimmed = (text || '').trim();
  if (!trimmed) return [];
  const data: unknown = JSON.parse(trimmed);
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [];

  const packages: Package[] = [];
  for (const [name, raw] of Object.entries(data as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object') continue;
    const info = raw as Record<string, unknown>;
    const current = typeof info.current === 'string' ? info.current : '';
    // "MISSING" means npm knows the name but it is not installed - not an upgrade.
    if (!current || current === 'MISSING') continue;
    const wanted = typeof info.wanted === 'string' ? info.wanted : '';
    const latest = typeof info.latest === 'string' ? info.latest : wanted;
    if (!latest) continue;
    packages.push({
      kind: 'npm',
      key: `npm:${name}`,
      id: name,
      name,
      current,
      latest,
      detail: 'global',
    });
  }
  return packages;
}

/** Detect outdated global npm packages. */
export async function detectNpm(
  lang: Lang = DEFAULT_LANG,
): Promise<{ version: string; packages: Package[]; error?: string }> {
  const npm = findNpm();
  if (!npm) {
    return { version: '', packages: [], error: t(lang, 'npm.err.notFound') };
  }
  const versionRes = await runNpm(['--version']);
  const version = versionRes.stdout.trim() || 'unknown';

  const res = await runNpm(['outdated', '--global', '--json']);
  if (res.error) {
    return {
      version,
      packages: [],
      error: t(lang, 'npm.err.callFailed', { error: res.error.message }),
    };
  }
  let packages: Package[] = [];
  try {
    // Exit code 1 with valid JSON means "there are outdated packages".
    packages = parseNpmOutdated(res.stdout);
  } catch (err) {
    const detail = res.stderr.trim() || (err instanceof Error ? err.message : String(err));
    return { version, packages: [], error: t(lang, 'npm.err.parseFailed', { detail }) };
  }
  if (res.code !== 0 && !res.stdout.trim()) {
    return {
      version,
      packages: [],
      error: t(lang, 'npm.err.outdatedFailed', {
        code: String(res.code),
        output: res.stderr.trim() || t(lang, 'npm.err.noOutput'),
      }),
    };
  }
  return { version, packages };
}
