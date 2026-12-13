/**
 * Cross-check of the version winget reports against what is really on disk.
 *
 * Why this exists:
 *   winget reports the INSTALLED version from the Windows uninstall registry
 *   (ARP). An application that updates ITSELF - writing a new version into a
 *   version-named subdirectory - usually never updates that registry entry, so
 *   winget keeps offering an "upgrade" that is already on disk. The user then
 *   downloads hundreds of megabytes for nothing.
 *
 * The check is deliberately conservative and only produces a HINT:
 *   1. the package is matched to an ARP entry (by name) and to its install
 *      directory;
 *   2. the directory must contain a subdirectory whose name starts with a
 *      version number (the signature of a self-updating application);
 *   3. that version must be >= the version winget offers.
 *
 * Packages without such a directory are never flagged, so ordinary packages
 * (a single flat install directory) cannot cause a false warning.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ArpEntry {
  displayName: string;
  displayVersion: string;
  installLocation: string;
  uninstallString: string;
}

/** The result of reading the uninstall registry, including the reason of a failure. */
export interface ArpReadResult {
  entries: ArpEntry[];
  /** Empty when the read worked, otherwise the reason (never swallowed silently). */
  error: string;
}

/** A package whose "upgrade" seems to be on disk already. */
export interface OnDiskHint {
  /** The package id the hint belongs to. */
  id: string;
  /** The version found on disk. */
  onDiskVersion: string;
  /** The version winget offers. */
  offeredVersion: string;
  /** Where it was found (for the user to look at). */
  directory: string;
}

const ARP_KEYS = [
  'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
];

/**
 * A short, readable reason for a failed registry read.
 *
 * PowerShell reports the position first ("At <file>:4 char:77") and the real
 * complaint on the next lines - the position is noise for the user.
 */
export function describeError(err: unknown): string {
  const stderr = (err as { stderr?: Buffer | string } | null)?.stderr;
  const raw = stderr
    ? String(stderr)
    : err instanceof Error
      ? err.message
      : String(err);
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^At\s+\S+:line\s+\d+|^At\s+\S+:\d+\s+char:\d+/i.test(l));
  const text = lines.join(' | ') || raw.trim();
  return text.length > 200 ? `${text.slice(0, 200)}...` : text;
}

/**
 * Build the PowerShell snippet that dumps the uninstall registry.
 *
 * The keys are joined with commas - a TRAILING comma would be a PowerShell
 * parse error ("Missing expression after ','"), the whole dump would fail and
 * the registry read would silently return nothing.
 */
export function buildArpScript(outFile: string): string {
  const keys = ARP_KEYS.map((k) => `  '${k}'`).join(',\r\n');
  return [
    '$keys = @(',
    keys,
    ')',
    '$res = foreach ($k in $keys) {',
    '  Get-ItemProperty $k -ErrorAction SilentlyContinue |',
    '    Where-Object { $_.DisplayName } |',
    '    Select-Object DisplayName, DisplayVersion, InstallLocation, UninstallString',
    '}',
    `[System.IO.File]::WriteAllText('${outFile.replace(/\\/g, '\\\\')}',`,
    '  ($res | ConvertTo-Json -Depth 3 -Compress), [System.Text.UTF8Encoding]::new($false))',
  ].join('\r\n');
}

/**
 * Read the uninstall registry.
 *
 * The data is written to a UTF-8 FILE and read back from there: the console
 * code page mangles non-ASCII names, the registry itself holds them correctly.
 */
export function readArpEntriesWithDiagnostics(): ArpReadResult {
  const outFile = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'batchofupgrade-arp-')),
    'arp.json',
  );
  const psFile = outFile.replace(/\.json$/, '.ps1');
  try {
    fs.writeFileSync(psFile, buildArpScript(outFile), 'utf8');
    execFileSync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psFile],
      { stdio: 'pipe', windowsHide: true },
    );
    const raw = fs.readFileSync(outFile, 'utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw || '[]');
    } catch {
      return { entries: [], error: 'the registry output is not valid JSON' };
    }
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const entries = list
      .filter((e): e is Record<string, unknown> => !!e && typeof e === 'object')
      .map((e) => ({
        displayName: String(e.DisplayName ?? ''),
        displayVersion: String(e.DisplayVersion ?? ''),
        installLocation: String(e.InstallLocation ?? ''),
        uninstallString: String(e.UninstallString ?? ''),
      }));
    return { entries, error: '' };
  } catch (err) {
    // The reason is kept: a broken script must not look like "nothing installed".
    return { entries: [], error: describeError(err) };
  } finally {
    try {
      fs.rmSync(path.dirname(outFile), { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
}

/** The uninstall registry entries; an empty list when the registry is unreadable. */
export function readArpEntries(): ArpEntry[] {
  return readArpEntriesWithDiagnostics().entries;
}

/** Normalise a name for comparison: lower case, without punctuation. */
export function normaliseName(text: string): string {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\s._\-()]/g, '');
}

/**
 * The comparison key of a package name.
 *
 * winget often appends the version to the name ("Qoder 0.5.21") while the
 * registry entry usually does not ("Qoder"). The trailing version is removed.
 */
export function nameKey(text: string): string {
  return normaliseName(String(text ?? '').replace(/\s+v?\d+(\.\d+)*\s*$/i, ''));
}

/** The install directory of an ARP entry, if it exists. */
export function installDirectory(entry: ArpEntry): string {
  if (entry.installLocation && fs.existsSync(entry.installLocation)) {
    return entry.installLocation;
  }
  const m = entry.uninstallString.match(/^"?([^"]+?\\[^"]+?\.exe)"/i);
  if (m) {
    const dir = m[1].slice(0, m[1].lastIndexOf('\\'));
    if (fs.existsSync(dir)) return dir;
  }
  return '';
}

/** Subdirectories whose name starts with a version number, e.g. "2.4.2-26120201". */
export function versionSubdirectories(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^\d+(\.\d+)+/.test(e.name))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

/** The numeric part of a version-like string ("2.4.2-26120201" -> "2.4.2"). */
export function numericVersion(text: string): string | null {
  const m = String(text ?? '').match(/^\d+(\.\d+)+/);
  return m ? m[0] : null;
}

/** Compare two dotted numeric versions. */
export function compareNumericVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number(n) || 0);
  const pb = b.split('.').map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x - y;
  }
  return 0;
}

/**
 * Find packages whose offered version already seems to be on disk.
 *
 * `packages` only needs `id`, `name` and `latest`.
 */
export function findOnDiskUpgrades(
  packages: Array<{ id: string; name: string; latest: string }>,
  entries: ArpEntry[],
): OnDiskHint[] {
  const hints: OnDiskHint[] = [];
  for (const pkg of packages) {
    const key = nameKey(pkg.name);
    const candidates = entries.filter(
      (e) => nameKey(e.displayName) === key || normaliseName(e.displayName) === normaliseName(pkg.name),
    );
    for (const entry of candidates) {
      const dir = installDirectory(entry);
      if (!dir) continue;
      const offered = numericVersion(pkg.latest);
      if (!offered) continue;
      for (const sub of versionSubdirectories(dir)) {
        const onDisk = numericVersion(sub);
        if (!onDisk) continue;
        if (compareNumericVersions(onDisk, offered) >= 0) {
          hints.push({
            id: pkg.id,
            onDiskVersion: onDisk,
            offeredVersion: pkg.latest,
            directory: dir,
          });
        }
      }
    }
  }
  return hints;
}
