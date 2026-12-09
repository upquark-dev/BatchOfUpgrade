/**
 * End-to-end check of the "generate" path: the same function the IPC handler
 * calls, writing real files into the project's tmp/ directory.
 *
 * Run from the project root:  cd app && npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { generateScripts, writeScripts } from '../src/main/generate.js';
import type { Package } from '../src/main/packages.js';

const TMP_ROOT = path.resolve(__dirname, '..', '..', '..', 'tmp', 'test-generate');

const winget: Package = {
  kind: 'winget',
  key: 'winget:Apple.Bonjour',
  id: 'Apple.Bonjour',
  name: 'Bonjour',
  current: '3.0.0.10',
  latest: '3.1.0.1',
  detail: 'winget',
};
const npmPkg: Package = {
  kind: 'npm',
  key: 'npm:typescript',
  id: 'typescript',
  name: 'typescript',
  current: '5.8.0',
  latest: '5.9.3',
  detail: 'global',
};
const pipPkg: Package = {
  kind: 'pip',
  key: 'pip:py-3.15::pytest',
  id: 'pytest',
  name: 'pytest',
  current: '8.4.2',
  latest: '9.2.0',
  detail: 'Python 3.15',
  env: 'py-3.15',
  envExe: 'py',
  envArg: '-3.15',
};

test('one script file per selected source', () => {
  const scripts = generateScripts(TMP_ROOT, [winget, npmPkg, pipPkg], 'silent', 'BatchOfUpgrade');
  assert.equal(scripts.length, 3);
  assert.deepEqual(
    scripts.map((s) => s.fileName),
    ['BatchOfUpgrade-Winget.bat', 'BatchOfUpgrade-Npm.bat', 'BatchOfUpgrade-Pip.bat'],
  );
  assert.deepEqual(
    scripts.map((s) => s.kind),
    ['winget', 'npm', 'pip'],
  );
});

test('each script contains only its own source', () => {
  const scripts = generateScripts(TMP_ROOT, [winget, npmPkg, pipPkg], 'silent', 'BatchOfUpgrade');
  const [w, n, p] = scripts;

  const wText = fs.readFileSync(w.path).toString('latin1');
  assert.ok(wText.includes('call :winget "Apple.Bonjour" "Bonjour"\r\n'));
  assert.ok(!wText.includes('call :npm'));
  assert.ok(!wText.includes('call :pip'));

  const nText = fs.readFileSync(n.path).toString('latin1');
  assert.ok(nText.includes('call :npm "typescript" "5.9.3" "typescript@5.9.3"\r\n'));
  assert.ok(!nText.includes('call :winget'));

  const pText = fs.readFileSync(p.path).toString('latin1');
  assert.ok(pText.includes('call :pip "py" "-3.15" "pytest" "9.2.0" "" "pytest==9.2.0"\r\n'));
  assert.ok(!pText.includes('call :winget'));
});

test('the written scripts are pure ASCII with CRLF only', () => {
  const scripts = generateScripts(TMP_ROOT, [winget, npmPkg, pipPkg], 'silent', 'BatchOfUpgrade');
  for (const script of scripts) {
    const bytes = fs.readFileSync(script.path);
    const text = bytes.toString('latin1');
    for (const byte of bytes) assert.ok(byte <= 0x7f, 'byte out of ASCII range');
    assert.ok(!text.includes('\n\n'));
    assert.ok(text.startsWith('@echo off\r\n'));
  }
});

test('only the selected sources produce a file', () => {
  const scripts = generateScripts(TMP_ROOT, [winget], 'silent', 'OnlyWinget');
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].fileName, 'OnlyWinget-Winget.bat');
  assert.ok(fs.existsSync(path.join(TMP_ROOT, 'OnlyWinget-Winget.bat')));
});

test('generate refuses an empty selection', () => {
  assert.throws(() => generateScripts(TMP_ROOT, [], 'silent', 'BatchOfUpgrade'), /请至少选择一个软件/);
});

test('the chosen directory receives all selected sources', () => {
  const dir = path.join(TMP_ROOT, 'chosen-dir');
  const scripts = writeScripts(dir, 'BatchOfUpgrade', [winget, npmPkg, pipPkg], 'silent');
  assert.deepEqual(
    scripts.map((s) => s.fileName),
    ['BatchOfUpgrade-Winget.bat', 'BatchOfUpgrade-Npm.bat', 'BatchOfUpgrade-Pip.bat'],
  );
  for (const script of scripts) {
    assert.equal(path.dirname(script.path), path.resolve(dir));
    assert.ok(fs.existsSync(script.path));
  }
});

test('the base name chosen in the dialog drives all three file names', () => {
  const dir = path.join(TMP_ROOT, 'chosen-dir-2');
  const scripts = writeScripts(dir, '我的升级', [winget, npmPkg, pipPkg], 'silent');
  assert.deepEqual(
    scripts.map((s) => s.fileName),
    ['我的升级-Winget.bat', '我的升级-Npm.bat', '我的升级-Pip.bat'],
  );
  // the scripts themselves stay pure ASCII (the CJK stem is not embedded)
  for (const script of scripts) {
    for (const byte of fs.readFileSync(script.path)) assert.ok(byte <= 0x7f);
  }
});
