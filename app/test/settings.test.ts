/**
 * The language has to survive a restart.
 *
 * The setting lives in a small JSON file inside the user data folder of
 * Electron. The functions are pure file operations, so they can be tested
 * without starting the app - what the app does with them (and that the file
 * really ends up in the user data folder) is proved by scripts/verify-lang.mjs.
 *
 * Run from the project root:  cd app && npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_LANG } from '../src/main/i18n.js';
import { initialLang, readLang, settingsFilePath, writeLang } from '../src/main/settings.js';

/** Everything the tests write stays inside the project's tmp/ directory. */
const TMP_ROOT = path.resolve(__dirname, '..', '..', '..', 'tmp', 'test-settings');

/** A throwaway folder below tmp/ - the tests must not write into the project. */
function tempDir(): string {
  const dir = path.join(TMP_ROOT, `run-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

test('the settings file lives in the user data folder', () => {
  const dir = path.join('C:\\Users\\me\\AppData\\Roaming\\BatchOfUpgrade');
  assert.equal(settingsFilePath(dir), path.join(dir, 'settings.json'));
});

test('a language survives a round trip through the file', () => {
  const dir = tempDir();
  const file = settingsFilePath(dir);
  assert.equal(writeLang(file, 'en'), true);
  assert.equal(readLang(file), 'en');
  assert.equal(initialLang(file), 'en');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the file is written as UTF-8 JSON', () => {
  const dir = tempDir();
  const file = settingsFilePath(dir);
  writeLang(file, 'zh');
  const raw = fs.readFileSync(file, 'utf8');
  assert.match(raw, /"lang":\s*"zh"/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a missing file means the default language', () => {
  const dir = tempDir();
  const file = settingsFilePath(dir);
  assert.equal(readLang(file), null);
  assert.equal(initialLang(file), DEFAULT_LANG);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a broken file does not stop the app', () => {
  const dir = tempDir();
  const file = settingsFilePath(dir);
  fs.writeFileSync(file, 'this is not json', 'utf8');
  assert.equal(readLang(file), null);
  assert.equal(initialLang(file), DEFAULT_LANG);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a language the app does not know is ignored', () => {
  const dir = tempDir();
  const file = settingsFilePath(dir);
  fs.writeFileSync(file, JSON.stringify({ lang: 'fr' }), 'utf8');
  assert.equal(readLang(file), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a folder that cannot be written does not throw', () => {
  // the file is inside a path that cannot exist (a file, not a folder)
  const dir = tempDir();
  const blocker = path.join(dir, 'blocker');
  fs.writeFileSync(blocker, 'x', 'utf8');
  const file = path.join(blocker, 'settings.json');
  assert.equal(writeLang(file, 'en'), false);
  assert.equal(readLang(file), null);
  fs.rmSync(dir, { recursive: true, force: true });
});
