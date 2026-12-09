/**
 * winget detection, capture and parsing - the single source of truth for the
 * Electron app (ported 1:1 from src/winget_upgrade.py).
 *
 * Parsing note (why this is deterministic across locales):
 *   The `winget upgrade` table pads each column to the width of its widest value,
 *   so the gap between two columns can be a *single* space (e.g. the row whose name
 *   or ID is the longest). Splitting on runs of 2+ spaces therefore breaks. Instead we
 *   take the 4 right-most whitespace-separated fields (source, available, current, id);
 *   the name is whatever remains on the left. Summary lines produce fewer than 5
 *   fields and are dropped. IDs always contain a '.', used as a sanity filter.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import type { OnDiskHint } from './installed.js';
import type { Package } from './packages.js';

export class WingetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WingetError';
  }
}

/** Sources winget reports in the last column of `winget upgrade`. */
const KNOWN_SOURCES = new Set([
  'winget',
  'msstore',
  'powershell',
  'windowsfeatures',
  'disk1',
  'rest',
]);

const ID_RE = /^[A-Za-z0-9.,_-]+$/;

interface Capture {
  code: number | null;
  stdout: Buffer;
  stderr: Buffer;
  error?: Error;
}

/** Run a command and collect its output; never throws. */
function runCapture(cmd: string, args: string[]): Promise<Capture> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { windowsHide: true });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout?.on('data', (d: Buffer) => out.push(d));
    child.stderr?.on('data', (d: Buffer) => err.push(d));
    child.on('error', (error: Error) => {
      resolve({ code: null, stdout: Buffer.concat(out), stderr: Buffer.concat(err), error });
    });
    child.on('close', (code) => {
      resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err) });
    });
  });
}

function localAliasPath(): string | null {
  const local = process.env.LOCALAPPDATA;
  if (!local) return null;
  return path.join(local, 'Microsoft', 'WindowsApps', 'winget.exe');
}

function pathMatches(): string[] {
  const out: string[] = [];
  const exts = (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean);
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      out.push(path.join(dir, 'winget' + ext.toLowerCase()));
    }
  }
  return out;
}

/**
 * Ordered executables to try for invoking winget.
 *
 * The bare "winget" comes first: CreateProcess resolves the App Execution Alias
 * even when a *stat* of it is blocked (which is why which()/exists() are useless
 * here). The per-user alias path and PATH scan are fallbacks for environments
 * where the alias directory is not on PATH.
 */
export function wingetCandidates(): string[] {
  const list: string[] = ['winget'];
  const alias = localAliasPath();
  if (alias) list.push(alias);
  list.push(...pathMatches());
  return Array.from(new Set(list));
}

let cachedWinget: string | null = null;

/**
 * Return a winget launcher that actually responds to `--version`.
 *
 * Candidates are probed by *running* them, never by stat/which, because winget is
 * an App Execution Alias whose reparse point may be un-stat-able in restricted
 * contexts yet still launches fine. The result is only used for *scanning*; the
 * generated .bat always invokes `winget` by name (a normal interactive shell has
 * it on PATH, and AGENTS.md forbids baking per-user absolute paths into scripts).
 */
export async function resolveWinget(): Promise<string> {
  if (cachedWinget) return cachedWinget;
  let lastErr = '';
  for (const cand of wingetCandidates()) {
    const res = await runCapture(cand, ['--version']);
    if (res.error) {
      lastErr = res.error.message;
      continue;
    }
    if (res.code === 0) {
      cachedWinget = cand;
      return cand;
    }
    lastErr = res.stderr.toString('utf8').trim() || `exit ${res.code}`;
  }
  throw new WingetError(
    'winget not found (no candidate responded to --version' +
      (lastErr ? `: ${lastErr}` : '') +
      ') - install App Installer from the Microsoft Store.',
  );
}

/** Test hook: forget the cached winget path. */
export function resetWingetCache(): void {
  cachedWinget = null;
}

/** Return winget's version string, or throw WingetError. */
export async function wingetVersion(): Promise<string> {
  const bin = await resolveWinget();
  const res = await runCapture(bin, ['--version']);
  if (res.error) throw new WingetError(`winget not found on PATH: ${res.error.message}`);
  if (res.code !== 0) {
    throw new WingetError(
      `winget --version failed (exit ${res.code}): ${res.stderr.toString('utf8').trim()}`,
    );
  }
  return res.stdout.toString('utf8').trim();
}

/**
 * Run `winget upgrade` and return its decoded stdout text.
 *
 * `--accept-source-agreements` prevents interactive source prompts;
 * `--include-unknown` also lists packages whose current version is unknown.
 */
export async function captureUpgrade(opts: { includeUnknown?: boolean } = {}): Promise<string> {
  const bin = await resolveWinget();
  const args = ['upgrade', '--accept-source-agreements'];
  if (opts.includeUnknown) args.push('--include-unknown');
  const res = await runCapture(bin, args);
  // winget may return non-zero (e.g. nothing to upgrade) yet still print a valid
  // table; we parse the stdout regardless and surface stderr only on hard errors.
  const out = res.stdout.toString('utf8');
  if (
    res.code !== 0 &&
    !out.includes('无可用升级') &&
    !out.includes('No available upgrades')
  ) {
    const err = res.stderr.toString('utf8').trim();
    throw new WingetError(`winget upgrade failed (exit ${res.code}): ${err || out.trim()}`);
  }
  return out;
}

/**
 * Split a table row into [name, packageId, current, available, source].
 *
 * Equivalent to Python's `line.rsplit(None, 4)`: the four right-most whitespace
 * separated fields are taken from the right, whatever remains on the left is the
 * name (which may itself contain spaces). Returns null when there are not enough
 * fields (summary / header lines).
 */
export function splitRow(line: string): string[] | null {
  const parts = line.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 5) return null;
  const tail = parts.slice(parts.length - 4);
  const head = parts.slice(0, parts.length - 4).join(' ');
  return [head, ...tail];
}

/** Index of the dashes line under the header, or -1. */
export function findSeparator(lines: string[]): number {
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s*-{10,}\s*$/.test(lines[i])) return i;
  }
  return -1;
}

function looksLikePackage(
  name: string,
  packageId: string,
  current: string,
  available: string,
  source: string,
): boolean {
  if (!name || !packageId) return false;
  // winget package identifiers always contain a dot and are ASCII-charset safe.
  if (!packageId.includes('.') || !ID_RE.test(packageId)) return false;
  // source column is ASCII from a known set.
  if (!KNOWN_SOURCES.has(source)) return false;
  return true;
}

/** Parse `winget upgrade` stdout into Package records. */
export function parseUpgrades(text: string): Package[] {
  const lines = text.split(/\r?\n/);
  const sepIdx = findSeparator(lines);
  if (sepIdx < 0) return [];

  const upgrades: Package[] = [];
  for (const line of lines.slice(sepIdx + 1)) {
    if (!line.trim()) continue;
    const fields = splitRow(line);
    if (!fields) continue;
    const [name, packageId, current, available, source] = fields;
    if (!looksLikePackage(name, packageId, current, available, source)) continue;
    upgrades.push({
      kind: 'winget',
      key: `winget:${packageId}`,
      id: packageId,
      name,
      current,
      latest: available,
      detail: source,
    });
  }
  return upgrades;
}

/**
 * Attach the "already on disk" hint to the packages that have one.
 *
 * Purely informational: the package keeps being offered as an upgrade, the
 * hint only tells the user that the new version seems to be installed already.
 */
export function applyOnDiskHints(packages: Package[], hints: OnDiskHint[]): Package[] {
  if (!hints.length) return packages;
  const byId = new Map(hints.map((h) => [h.id, h]));
  return packages.map((p) => {
    const hint = byId.get(p.id);
    return hint ? { ...p, onDiskVersion: hint.onDiskVersion } : p;
  });
}

/** Natural sort key for version-like strings (dots/underscores/dashes/plus). */
export function versionKey(value: string): Array<[number, number, string]> {
  const key: Array<[number, number, string]> = [];
  for (const part of String(value ?? '').trim().split(/[._+-]/)) {
    key.push(/^\d+$/.test(part) ? [0, Number(part), ''] : [1, 0, part.toLowerCase()]);
  }
  return key;
}
