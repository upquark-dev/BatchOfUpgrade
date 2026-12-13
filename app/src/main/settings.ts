/**
 * The persisted settings of the app.
 *
 * Right now there is exactly one setting: the interface language. It lives in
 * a small JSON file inside the user data folder of Electron (the folder that
 * already holds the Chromium cache), so it survives a restart and - unlike a
 * file next to the program - also survives an in-place update (the update
 * replaces the whole program folder).
 *
 * The functions are PURE file operations (no Electron), so they can be tested
 * without starting the app. Every failure is swallowed: a missing or broken
 * settings file must never keep the app from starting.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_LANG, isLang, type Lang } from './i18n.js';

/** The name of the settings file inside the user data folder. */
export const SETTINGS_FILE = 'settings.json';

/** The full path of the settings file. */
export function settingsFilePath(userDataDir: string): string {
  return path.join(userDataDir, SETTINGS_FILE);
}

/**
 * The language of the settings file.
 *
 * Returns null when there is no file, it cannot be read or it does not name a
 * language the app knows - the caller then uses the default.
 */
export function readLang(file: string): Lang | null {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== 'object') return null;
    const lang = (data as { lang?: unknown }).lang;
    return isLang(lang) ? lang : null;
  } catch {
    return null;
  }
}

/**
 * Write the language into the settings file.
 *
 * Returns false when the file could not be written (a read-only user data
 * folder, for instance) - the app then simply forgets the choice.
 */
export function writeLang(file: string, lang: Lang): boolean {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ lang }, null, 2)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/** The language to start with: the saved one, or the default. */
export function initialLang(file: string): Lang {
  return readLang(file) ?? DEFAULT_LANG;
}
