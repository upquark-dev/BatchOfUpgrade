/**
 * Writing the .bat files - the one place that touches the disk.
 *
 * One script per source: <base>-Winget.bat / <base>-Npm.bat / <base>-Pip.bat.
 * Only the sources the user actually selected produce a file.
 *
 * Kept out of main.ts so the shipped code path is exactly what the tests
 * exercise: resolve the path (inside the program's own directory, always .bat),
 * render the script, assert it is pure ASCII, write it as bytes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { assertAscii, renderSourceBat } from './bat.js';
import { validateMode } from './commands.js';
import { DEFAULT_LANG, t, type Lang } from './i18n.js';
import { SOURCE_KINDS, type Package, type SourceKind } from './packages.js';
import { scriptFileName } from './paths.js';

export interface GeneratedScript {
  /** Which source this script belongs to. */
  kind: SourceKind;
  /** Absolute path of the written file. */
  path: string;
  /** File name only. */
  fileName: string;
  /** How many upgrade commands it contains. */
  count: number;
  /** The script content (used by the preview). */
  content: string;
}

/** Build the scripts (without writing them). */
export function buildScripts(
  packages: Package[],
  mode: string,
  baseName: string | null | undefined,
): GeneratedScript[] {
  const m = validateMode(mode);
  const scripts: GeneratedScript[] = [];
  for (const kind of SOURCE_KINDS) {
    const items = packages.filter((p) => p.kind === kind);
    if (!items.length) continue;
    scripts.push({
      kind,
      fileName: scriptFileName(baseName, kind),
      path: '',
      count: items.length,
      content: renderSourceBat(items, kind, { mode: m }),
    });
  }
  return scripts;
}

/**
 * Write the scripts of every selected source into `targetDir`.
 *
 * The file names are derived from `baseName`, so all sources of one run end up
 * in the same directory with a consistent stem (BatchOfUpgrade-Winget.bat, ...).
 */
export function writeScripts(
  targetDir: string,
  baseName: string | null | undefined,
  packages: Package[],
  mode: string,
  lang: Lang = DEFAULT_LANG,
): GeneratedScript[] {
  const scripts = buildScripts(packages, mode, baseName);
  if (!scripts.length) throw new Error(t(lang, 'err.selectOne'));
  const dir = path.resolve(targetDir);
  for (const script of scripts) {
    const target = path.join(dir, script.fileName);
    assertAscii(script.content);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    // latin1 writes the ASCII bytes verbatim, so the file stays code-page neutral.
    fs.writeFileSync(target, Buffer.from(script.content, 'latin1'));
    script.path = target;
  }
  return scripts;
}

/** Build and write one script per selected source, into the program's own directory. */
export function generateScripts(
  rootDir: string,
  packages: Package[],
  mode: string,
  baseName: string | null | undefined,
): GeneratedScript[] {
  return writeScripts(rootDir, baseName, packages, mode);
}
