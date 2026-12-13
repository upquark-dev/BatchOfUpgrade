/**
 * The window / page title must carry the version of the running build.
 *
 * The title is formatted in ONE place (src/main/title.ts): the main process
 * uses it for the BrowserWindow and hands the finished string to the renderer,
 * which writes it into document.title. A drifting second format would show a
 * different version in the title bar than in the page - so the format is
 * pinned down here.
 *
 * Run from the project root:  cd app && npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { BASE_TITLE, TITLE_SUFFIX, baseTitle, windowTitle } from '../src/main/title.js';

test('the title carries the version of the build', () => {
  assert.equal(windowTitle('1.0.0'), 'BatchOfUpgrade 1.0.0 · 升级脚本生成器');
  assert.equal(windowTitle('1.2.3'), 'BatchOfUpgrade 1.2.3 · 升级脚本生成器');
});

test('the title follows the interface language', () => {
  assert.equal(windowTitle('1.0.0', 'en'), 'BatchOfUpgrade 1.0.0 · Upgrade Script Generator');
  assert.equal(windowTitle('1.0.0', 'zh'), 'BatchOfUpgrade 1.0.0 · 升级脚本生成器');
  assert.equal(baseTitle('en'), 'BatchOfUpgrade · Upgrade Script Generator');
  assert.equal(baseTitle('zh'), BASE_TITLE);
});

test('a missing version leaves no dangling separator behind', () => {
  assert.equal(windowTitle(''), BASE_TITLE);
  assert.equal(windowTitle('   '), BASE_TITLE);
  assert.equal(windowTitle(undefined), BASE_TITLE);
  assert.equal(windowTitle(null), BASE_TITLE);
});

test('the suffix is the same in the base title and in the versioned one', () => {
  assert.equal(BASE_TITLE, `BatchOfUpgrade · ${TITLE_SUFFIX}`);
  assert.ok(windowTitle('1.0.0').endsWith(`· ${TITLE_SUFFIX}`));
});

test('the version of the title is the version of package.json', () => {
  // The version has exactly one source: app/package.json. The exe carries the
  // same number in its version resource (set-exe-version.mjs).
  const pkg = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf8'),
  );
  assert.equal(windowTitle(pkg.version), `BatchOfUpgrade ${pkg.version} · ${TITLE_SUFFIX}`);
});

test('the renderer does not format the title on its own', () => {
  // The renderer has no node access, so it must not build a title string
  // itself - it takes the finished one from the main process.
  const renderer = fs.readFileSync(
    path.resolve(__dirname, '..', '..', 'src', 'renderer', 'renderer.js'),
    'utf8',
  );
  assert.match(renderer, /document\.title\s*=\s*meta\.title/);
  assert.doesNotMatch(renderer, /BatchOfUpgrade\s*\$\{/);
});
