/**
 * Deterministic validation of the output-path rules (port of the Python helper
 * safe_out_path): the generated .bat may only land inside the program's own
 * directory and is always forced to end in .bat.
 *
 * Run from the project root:  cd app && npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  DEFAULT_OUT_BASE,
  assetPath,
  deriveBaseName,
  resolveAppRoot,
  resolveUserPath,
  safeOutPath,
  scriptFileName,
} from '../src/main/paths.js';

const ROOT = path.resolve('C:/portable/BatchOfUpgrade');

test('the default base name is BatchOfUpgrade', () => {
  assert.equal(DEFAULT_OUT_BASE, 'BatchOfUpgrade');
});

test('every source gets its own script file name', () => {
  assert.equal(scriptFileName('BatchOfUpgrade', 'winget'), 'BatchOfUpgrade-Winget.bat');
  assert.equal(scriptFileName('BatchOfUpgrade', 'npm'), 'BatchOfUpgrade-Npm.bat');
  assert.equal(scriptFileName('BatchOfUpgrade', 'pip'), 'BatchOfUpgrade-Pip.bat');
  assert.equal(scriptFileName('', 'winget'), 'BatchOfUpgrade-Winget.bat');
  assert.equal(scriptFileName(undefined, 'npm'), 'BatchOfUpgrade-Npm.bat');
});

test('a .bat suffix on the base is replaced, not doubled', () => {
  assert.equal(scriptFileName('BatchOfUpgrade.bat', 'winget'), 'BatchOfUpgrade-Winget.bat');
  assert.equal(scriptFileName('MyTools.BAT', 'pip'), 'MyTools-Pip.bat');
});

test('the default name stays inside the root', () => {
  assert.equal(safeOutPath(ROOT, ''), path.join(ROOT, 'BatchOfUpgrade-Winget.bat'));
  assert.equal(safeOutPath(ROOT, undefined), path.join(ROOT, 'BatchOfUpgrade-Winget.bat'));
  assert.equal(safeOutPath(ROOT, '   '), path.join(ROOT, 'BatchOfUpgrade-Winget.bat'));
});

test('a non-.bat suffix is forced to .bat', () => {
  assert.equal(safeOutPath(ROOT, 'a.txt'), path.join(ROOT, 'a.bat'));
  assert.equal(safeOutPath(ROOT, 'a'), path.join(ROOT, 'a.bat'));
  assert.equal(safeOutPath(ROOT, 'a.BAT'), path.join(ROOT, 'a.BAT'));
});

test('a relative sub directory is allowed', () => {
  assert.equal(safeOutPath(ROOT, 'out/a'), path.join(ROOT, 'out', 'a.bat'));
});

test('an absolute path inside the root is allowed', () => {
  assert.equal(safeOutPath(ROOT, path.join(ROOT, 'x.bat')), path.join(ROOT, 'x.bat'));
});

test('paths outside the root are rejected', () => {
  assert.throws(() => safeOutPath(ROOT, 'C:/Windows/x.bat'), /输出路径/);
  assert.throws(() => safeOutPath(ROOT, '../escape.bat'), /输出路径/);
  assert.throws(() => safeOutPath(ROOT, 'sub/../../escape.bat'), /输出路径/);
});

test('the green build writes next to the exe, the dev run writes to the project root', () => {  // packaged: <green folder>/BatchOfUpgrade.exe
  assert.equal(
    resolveAppRoot('C:/portable/BatchOfUpgrade/BatchOfUpgrade.exe', 'C:/portable/BatchOfUpgrade/resources/app'),
    path.resolve('C:/portable/BatchOfUpgrade'),
  );
  // development: app/node_modules/electron/dist/electron.exe
  assert.equal(
    resolveAppRoot(
      path.resolve('D:/proj/app/node_modules/electron/dist/electron.exe'),
      path.resolve('D:/proj/app'),
    ),
    path.resolve('D:/proj'),
  );
});

test('the base name is recovered from the file name the user chose', () => {
  assert.equal(deriveBaseName('BatchOfUpgrade-Winget.bat'), 'BatchOfUpgrade');
  assert.equal(deriveBaseName('BatchOfUpgrade-Npm.bat'), 'BatchOfUpgrade');
  assert.equal(deriveBaseName('BatchOfUpgrade-Pip.bat'), 'BatchOfUpgrade');
  // a name without a source label is kept as-is
  assert.equal(deriveBaseName('我的升级.bat'), '我的升级');
  assert.equal(deriveBaseName('我的升级'), '我的升级');
  // an empty choice falls back to the default
  assert.equal(deriveBaseName(''), DEFAULT_OUT_BASE);
  assert.equal(deriveBaseName('   '), DEFAULT_OUT_BASE);
});

test('a user chosen path may be anywhere, but is always forced to .bat', () => {
  assert.equal(
    resolveUserPath(ROOT, 'D:/Users/me/Desktop/BatchOfUpgrade-Winget.bat'),
    path.resolve('D:/Users/me/Desktop/BatchOfUpgrade-Winget.bat'),
  );
  assert.equal(
    resolveUserPath(ROOT, 'D:/Users/me/Desktop/BatchOfUpgrade-Winget.txt'),
    path.resolve('D:/Users/me/Desktop/BatchOfUpgrade-Winget.bat'),
  );
  assert.equal(resolveUserPath(ROOT, 'sub/a'), path.join(ROOT, 'sub', 'a.bat'));
  assert.throws(() => resolveUserPath(ROOT, '   '), /保存位置/);
});

test('the icon lives in the assets folder next to the app', () => {
  // app/out/src/main -> app/assets  (source run)
  // <green>/resources/app/out/src/main -> <green>/resources/app/assets
  assert.equal(path.basename(assetPath('icon.ico')), 'icon.ico');
  assert.equal(path.basename(path.dirname(assetPath('icon.ico'))), 'assets');
});
