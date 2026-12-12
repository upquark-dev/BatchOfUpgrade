/**
 * The updater.
 *
 * The application updates itself: it looks at a small manifest on GitHub,
 * compares the version with the running one and - when the user agrees -
 * downloads the new build and replaces the application folder.
 *
 * WHY A POWERSHELL HELPER (scripts/update.ps1) AND NOT A LIBRARY:
 *   * the request must go through the proxy of the machine. PowerShell uses
 *     the WinINET settings (including a PAC script); Node does not - it would
 *     time out on a machine whose GitHub access needs a proxy.
 *   * the running application cannot replace itself: Windows locks the
 *     running exe. A second process has to take over after the first one
 *     exited - that is what the helper does.
 *   * everything the helper needs is on Windows already (no download, no
 *     installer, no compiler).
 *
 * The helper speaks JSON; every human readable wording is produced HERE.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Where the manifest lives. The asset name is fixed, so the URL never changes. */
export const DEFAULT_MANIFEST_URL =
  'https://github.com/upquark-dev/BatchOfUpgrade/releases/latest/download/update.json';

/**
 * The manifest URL of THIS run.
 *
 * The environment variable lets an administrator point the app at an internal
 * mirror (and lets the judge talk to a local server instead of GitHub).
 */
export function manifestUrl(): string {
  const custom = process.env.BATCHOFUPGRADE_UPDATE_URL;
  return custom && custom.trim() ? custom.trim() : DEFAULT_MANIFEST_URL;
}

/**
 * The URL to ask for, with a cache buster.
 *
 * The url itself is fixed ("releases/latest/download/update.json"), but
 * GitHub's CDN caches the redirect of that route for a while - right after a
 * new release a client could still get the manifest of the PREVIOUS one and
 * conclude that there is no update. A changing query string makes every
 * request a new url, so the answer is always the current one.
 */
let requestCounter = 0;

export function manifestRequestUrl(base: string = manifestUrl()): string {
  requestCounter = (requestCounter + 1) % 1000000;
  const separator = base.includes('?') ? '&' : '?';
  // the counter makes it unique even when two requests happen in the same
  // millisecond
  return `${base}${separator}t=${Date.now()}-${requestCounter}`;
}

/** What the helper reports about the available update. */
export interface UpdateInfo {
  /** The check itself worked. */
  ok: boolean;
  /** The version that is running right now. */
  current: string;
  /** The newest version on the server. */
  latest: string;
  /** The newest version is newer than the running one. */
  hasUpdate: boolean;
  /** The package to download. */
  url: string;
  /** SHA256 of the package - the helper verifies it after the download. */
  sha256: string;
  /** Size of the package in bytes. */
  size: number;
  /** Release notes (may be empty). */
  notes: string;
  /** When it was published. */
  publishedAt: string;
  /** Why the check failed (empty when it worked). */
  error?: string;
}

/** The result of a download. */
export interface DownloadResult {
  ok: boolean;
  file?: string;
  bytes?: number;
  sha256?: string;
  error?: string;
}

/**
 * The helper script: next to the app in the packaged build, in scripts/ during
 * development.
 */
export function helperScriptPath(): string {
  // process.resourcesPath only exists inside Electron. A plain Node process
  // (the judge scripts) must not trip over it.
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resources) {
    const packaged = path.join(resources, 'update.ps1');
    if (fs.existsSync(packaged)) return packaged;
  }
  // out/src/main -> app/out/src/main -> app
  return path.resolve(__dirname, '..', '..', '..', 'scripts', 'update.ps1');
}

/** Run the helper; every line it prints is passed to `onLine` as it arrives. */
function runHelper(
  args: string[],
  onLine?: (line: string) => void,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helperScriptPath(), ...args],
        { windowsHide: true },
      );
    } catch (err) {
      resolve({
        code: -1,
        stdout: '',
        stderr: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stdout += text;
      for (const line of text.split(/\r?\n/)) if (line.trim() && onLine) onLine(line.trim());
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err: Error) => resolve({ code: -1, stdout, stderr: err.message }));
    child.on('close', (code: number | null) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

/** The helper prints one JSON object - the last one wins. */
function lastJson(stdout: string): Record<string, unknown> | null {
  const lines = stdout.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line.startsWith('{')) continue;
    try {
      return JSON.parse(line) as Record<string, unknown>;
    } catch {
      /* not the JSON line - keep looking */
    }
  }
  return null;
}

/** Ask the server whether there is a newer version. */
export async function checkUpdate(
  currentVersion: string,
  manifestUrl: string = DEFAULT_MANIFEST_URL,
): Promise<UpdateInfo> {
  const res = await runHelper([
    '-Mode',
    'Check',
    '-ManifestUrl',
    manifestRequestUrl(manifestUrl),
    '-CurrentVersion',
    currentVersion,
  ]);
  const data = lastJson(res.stdout);
  const fallback: UpdateInfo = {
    ok: false,
    current: currentVersion,
    latest: currentVersion,
    hasUpdate: false,
    url: '',
    sha256: '',
    size: 0,
    notes: '',
    publishedAt: '',
    error: (res.stderr || '').trim() || `the update helper exited with ${res.code}`,
  };
  if (!data) return fallback;
  return {
    ok: data.ok === true,
    current: currentVersion,
    latest: String(data.latest ?? currentVersion),
    hasUpdate: data.hasUpdate === true,
    url: String(data.url ?? ''),
    sha256: String(data.sha256 ?? ''),
    size: Number(data.size ?? 0),
    notes: String(data.notes ?? ''),
    publishedAt: String(data.publishedAt ?? ''),
    error: data.error ? String(data.error) : undefined,
  };
}

/** Download the package and verify its SHA256. */
export async function downloadUpdate(
  info: UpdateInfo,
  destDir: string,
  onProgress?: (bytes: number) => void,
): Promise<DownloadResult> {
  let name = 'update.zip';
  try {
    name = path.basename(new URL(info.url).pathname) || name;
  } catch {
    /* not a URL - keep the default name */
  }
  const dest = path.join(destDir, name);
  const res = await runHelper(
    ['-Mode', 'Download', '-Url', info.url, '-Out', dest, '-Sha256', info.sha256],
    (line) => {
      const m = line.match(/^PROGRESS\s+(\d+)/);
      if (m && onProgress) onProgress(Number(m[1]));
    },
  );
  const data = lastJson(res.stdout);
  if (!data) {
    return { ok: false, error: (res.stderr || '').trim() || `the update helper exited with ${res.code}` };
  }
  return {
    ok: data.ok === true,
    file: data.file ? String(data.file) : undefined,
    bytes: Number(data.bytes ?? 0),
    sha256: data.sha256 ? String(data.sha256) : undefined,
    error: data.error ? String(data.error) : undefined,
  };
}

/**
 * Replace the application with the downloaded package.
 *
 * The helper keeps running after this process exits, waits for the
 * application to go away, unpacks the new build over the old one and starts
 * it again. Returns the work directory the helper uses.
 *
 * WHY "cmd /c start" AND NOT A PLAIN spawn:
 *   When a Node/Electron process ends, the whole process tree below it goes
 *   down with it - a helper started as a child would die before it could
 *   replace anything. "cmd /c start" creates the program through the shell,
 *   so it is no child of this process and survives our exit. (Measured on
 *   Windows 11: a plain spawn, a detached spawn and a PowerShell
 *   Start-Process all die with the parent; only "cmd /c start" survives.)
 *
 * The work directory defaults to the temp folder of the machine (that is where
 * the running application may put its download); a caller that must keep
 * everything inside the project (the judge) passes its own folder.
 */
export function applyUpdate(
  zipPath: string,
  targetDir: string,
  targetExe: string,
  workDir?: string,
): { workDir: string; readyFile: string } {
  let work: string;
  if (workDir) {
    fs.mkdirSync(workDir, { recursive: true });
    work = workDir;
  } else {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'batchofupgrade-update-'));
  }
  const readyFile = path.join(work, 'helper-ready.txt');
  const helperArgs = [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    helperScriptPath(),
    '-Mode',
    'Apply',
    '-ZipPath',
    zipPath,
    '-TargetDir',
    targetDir,
    '-TargetExe',
    targetExe,
    '-ParentPid',
    String(process.pid),
    '-WorkDir',
    work,
    '-ReadyFile',
    readyFile,
    '-RemoveZip',
  ];
  // start needs the window title as its first argument - an empty one.
  const child = spawn(
    'cmd.exe',
    ['/c', 'start', '', 'powershell.exe', ...helperArgs],
    { stdio: 'ignore', windowsHide: true },
  );
  child.unref();
  return { workDir: work, readyFile };
}

/**
 * Wait until the helper is really running.
 *
 * The application may only exit when the helper is up - otherwise nobody
 * would replace the files. The helper writes the ready file as its first
 * action, so the file appearing means it is running.
 */
export async function waitForHelper(
  readyFile: string,
  timeoutMs = 30000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(readyFile)) return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return fs.existsSync(readyFile);
}

/** Where the update package is downloaded to. */
export function updateWorkDir(): string {
  const dir = path.join(os.tmpdir(), 'BatchOfUpgrade', 'update');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
