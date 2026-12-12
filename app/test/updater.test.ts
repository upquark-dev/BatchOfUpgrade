/**
 * The updater must never break the application.
 *
 * Three things are pinned down here:
 *   1. the manifest url - the app reads ONE fixed asset, so the url must
 *      never change, and an administrator may point it at a mirror;
 *   2. the helper script must be FOUND - a plain node process has no
 *      process.resourcesPath, and a lookup that trips over it killed the whole
 *      updater once;
 *   3. the helper script must stay ASCII: PowerShell 5.1 reads a BOM-less
 *      UTF-8 file as ANSI, so a Chinese comment would break the parser.
 *
 * Run from the project root:  cd app && npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_MANIFEST_URL,
  helperScriptPath,
  manifestRequestUrl,
  manifestUrl,
} from '../src/main/updater.js';

const APP_DIR = path.resolve(__dirname, '..', '..');

test('the manifest url is fixed - the asset name never changes', () => {
  assert.equal(
    DEFAULT_MANIFEST_URL,
    'https://github.com/upquark-dev/BatchOfUpgrade/releases/latest/download/update.json',
  );
  const previous = process.env.BATCHOFUPGRADE_UPDATE_URL;
  delete process.env.BATCHOFUPGRADE_UPDATE_URL;
  try {
    assert.equal(manifestUrl(), DEFAULT_MANIFEST_URL);
  } finally {
    if (previous === undefined) delete process.env.BATCHOFUPGRADE_UPDATE_URL;
    else process.env.BATCHOFUPGRADE_UPDATE_URL = previous;
  }
});

test('an administrator may point the app at a mirror', () => {
  const previous = process.env.BATCHOFUPGRADE_UPDATE_URL;
  try {
    process.env.BATCHOFUPGRADE_UPDATE_URL = 'http://127.0.0.1:1234/update.json';
    assert.equal(manifestUrl(), 'http://127.0.0.1:1234/update.json');
    // an empty value must fall back to the official url
    process.env.BATCHOFUPGRADE_UPDATE_URL = '   ';
    assert.equal(manifestUrl(), DEFAULT_MANIFEST_URL);
  } finally {
    if (previous === undefined) delete process.env.BATCHOFUPGRADE_UPDATE_URL;
    else process.env.BATCHOFUPGRADE_UPDATE_URL = previous;
  }
});

test('the manifest is asked for with a cache buster', () => {
  // GitHub's CDN caches the redirect of "releases/latest/download/..." for a
  // while: right after a new release the client could get the manifest of the
  // PREVIOUS one. The query string makes every request a new url.
  const first = manifestRequestUrl(DEFAULT_MANIFEST_URL);
  const second = manifestRequestUrl(DEFAULT_MANIFEST_URL);
  assert.ok(first.startsWith(`${DEFAULT_MANIFEST_URL}?`), first);
  assert.notEqual(first, second);
  // the path must not change - only the query
  assert.equal(first.split('?')[0], DEFAULT_MANIFEST_URL);
  // a mirror that already has a query keeps it
  const mirror = manifestRequestUrl('http://127.0.0.1:1234/update.json?a=1');
  assert.ok(mirror.startsWith('http://127.0.0.1:1234/update.json?a=1&'), mirror);
});

test('the helper script is found - also outside Electron', () => {
  // process.resourcesPath only exists inside Electron. The lookup must not
  // trip over it: that crash made the whole updater fail silently.
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resources === undefined) {
    const found = helperScriptPath();
    assert.ok(fs.existsSync(found), `the helper script is missing: ${found}`);
    assert.equal(path.basename(found), 'update.ps1');
  }
});

test('the helper script stays ASCII (PowerShell 5.1 reads it as ANSI)', () => {
  const raw = fs.readFileSync(path.join(APP_DIR, 'scripts', 'update.ps1'));
  for (const byte of raw) {
    assert.ok(byte < 128, `the helper script must not contain a non ASCII byte (0x${byte.toString(16)})`);
  }
});

test('the portable build carries the helper next to the app', () => {
  // The packaged build must contain resources/update.ps1 - without it the
  // application cannot update itself.
  const packager = fs.readFileSync(
    path.join(APP_DIR, 'scripts', 'package-portable.mjs'),
    'utf8',
  );
  assert.match(packager, /update\.ps1/);
  assert.match(packager, /resources/);
});
