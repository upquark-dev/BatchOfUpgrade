/**
 * Output-path rules - ported 1:1 from src/winget_gui.py / src/winget_web.py.
 *
 * The generated .bat may only be written inside the program's own directory
 * (the folder that contains the .exe in the green build, the project root when
 * running from source), and it is always forced to end in .bat.
 */
import path from 'node:path';
import { DEFAULT_LANG, t, type Lang } from './i18n.js';
import type { SourceKind } from './packages.js';

/** Base name of the generated scripts (one file per source). */
export const DEFAULT_OUT_BASE = 'BatchOfUpgrade';

/** Suffix used for each source's script file. */
export const SOURCE_LABELS: Record<SourceKind, string> = {
  winget: 'Winget',
  npm: 'Npm',
  pip: 'Pip',
};

/**
 * File name of one source's script: <base>-<Source>.bat
 *
 * A ".bat" suffix on the base is accepted and replaced, so both "BatchOfUpgrade"
 * and "BatchOfUpgrade.bat" produce "BatchOfUpgrade-Winget.bat".
 */
export function scriptFileName(base: string | null | undefined, kind: SourceKind): string {
  const raw = (base ?? '').trim() || DEFAULT_OUT_BASE;
  const stem = raw.replace(/\.bat$/i, '');
  return `${stem}-${SOURCE_LABELS[kind]}.bat`;
}

/**
 * Recover the base name from a file name the user chose in the save dialog.
 *
 * "BatchOfUpgrade-Winget.bat" -> "BatchOfUpgrade"; "我的升级.bat" -> "我的升级".
 * The other sources' files are derived from this base in the same directory.
 */
export function deriveBaseName(fileName: string | null | undefined): string {
  const stem = (fileName ?? '').trim().replace(/\.bat$/i, '');
  for (const label of Object.values(SOURCE_LABELS)) {
    const suffix = `-${label}`;
    if (stem.length > suffix.length && stem.toLowerCase().endsWith(suffix.toLowerCase())) {
      return stem.slice(0, stem.length - suffix.length);
    }
  }
  return stem || DEFAULT_OUT_BASE;
}

/**
 * Resolve a path the user picked in the native save dialog.
 *
 * Unlike safeOutPath this accepts any absolute path - the user chose it on
 * purpose - but it still forces the .bat suffix. A relative path stays inside
 * rootDir.
 */
export function resolveUserPath(
  rootDir: string,
  raw: string | null | undefined,
  lang: Lang = DEFAULT_LANG,
): string {
  const name = (raw ?? '').trim();
  if (!name) throw new Error(t(lang, 'err.noSavePath'));
  const root = path.resolve(rootDir);
  const candidate = path.isAbsolute(name) ? path.resolve(name) : path.resolve(root, name);
  if (path.extname(candidate).toLowerCase() !== '.bat') {
    const ext = path.extname(candidate);
    return candidate.slice(0, candidate.length - ext.length) + '.bat';
  }
  return candidate;
}

/**
 * Resolve an output path forced under `rootDir` with a .bat suffix.
 *
 * Throws when the resolved path escapes rootDir.
 */
export function safeOutPath(
  rootDir: string,
  raw?: string | null,
  lang: Lang = DEFAULT_LANG,
): string {
  const root = path.resolve(rootDir);
  const name = (raw ?? '').trim() || scriptFileName('', 'winget');
  const candidate = path.isAbsolute(name) ? path.resolve(name) : path.resolve(root, name);
  if (candidate !== root && !candidate.startsWith(root + path.sep)) {
    throw new Error(t(lang, 'err.outputOutside'));
  }
  if (path.extname(candidate).toLowerCase() !== '.bat') {
    const ext = path.extname(candidate);
    return candidate.slice(0, candidate.length - ext.length) + '.bat';
  }
  return candidate;
}

/**
 * Directory the generated .bat may be written into.
 *
 * Green build: the folder containing the .exe (self-contained, copy-as-is).
 * Source run : the project root, so development output lands next to the sources.
 */
export function resolveAppRoot(execPath: string, appPath: string): string {
  // Packaged: process.execPath is <green folder>/Upgrade.exe.
  const exeDir = path.dirname(path.resolve(execPath));
  // Development: electron.exe lives in app/node_modules/electron/dist -> project root.
  if (exeDir.toLowerCase().includes(path.join('node_modules', 'electron'))) {
    return path.resolve(appPath, '..');
  }
  return exeDir;
}

/**
 * Path of a bundled asset (the application icon).
 *
 * The assets folder sits next to package.json in both layouts:
 *   green build : <green folder>/resources/app/assets/<name>
 *   source run  : app/assets/<name>
 * `__dirname` is <app>/out/src/main in both cases, so the relative walk is the
 * same - the same trick the renderer path uses.
 */
export function assetPath(name: string): string {
  return path.join(__dirname, '..', '..', '..', 'assets', name);
}
