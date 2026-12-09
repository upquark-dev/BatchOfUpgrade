/**
 * Validation of the cleanup of stale temporary log files.
 *
 * The generated scripts write one log file per package into %TEMP% and delete
 * them again before they exit. When a script is interrupted (Ctrl+C) the
 * cleanup never runs, so the app removes the leftovers when it starts.
 *
 * Both product names are covered: the scripts used to be called UpgradeKit, so
 * leftovers of that name must still be recognised and removed.
 *
 * Run from the project root:  cd app && npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { LOG_FILE_PATTERN, cleanupStaleLogs, staleLogNames } from '../src/main/cleanup.js';

const WORK = path.resolve(__dirname, '..', '..', '..', 'tmp', 'test-cleanup');

function setup(files: string[]): string {
  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(WORK, { recursive: true });
  for (const name of files) fs.writeFileSync(path.join(WORK, name), 'x');
  return WORK;
}

function makeOld(dir: string, name: string): string {
  const file = path.join(dir, name);
  const old = Date.now() - 2 * 60 * 60 * 1000;
  fs.utimesSync(file, new Date(old), new Date(old));
  return file;
}

test('only the exact log file name pattern is considered', () => {
  // the current product name
  assert.ok(LOG_FILE_PATTERN.test('BatchOfUpgrade_1234_5678_1.log'));
  assert.ok(LOG_FILE_PATTERN.test('BatchOfUpgrade_1_2_345.log'));
  // the previous product name - leftovers of it must still be recognised
  assert.ok(LOG_FILE_PATTERN.test('UpgradeKit_1234_5678_1.log'));
  assert.ok(LOG_FILE_PATTERN.test('UpgradeKit_1_2_345.log'));
  // not our files
  assert.ok(!LOG_FILE_PATTERN.test('BatchOfUpgrade.log'));
  assert.ok(!LOG_FILE_PATTERN.test('BatchOfUpgrade_abc_def_1.log'));
  assert.ok(!LOG_FILE_PATTERN.test('BatchOfUpgrade_1_2_3.txt'));
  assert.ok(!LOG_FILE_PATTERN.test('important.log'));
  assert.ok(!LOG_FILE_PATTERN.test('BatchOfUpgrade_1_2_3.log.bak'));
  assert.ok(!LOG_FILE_PATTERN.test('UpgradeKit.log'));
  assert.ok(!LOG_FILE_PATTERN.test('UpgradeKit_1_2_3.txt'));
});

test('a fresh log file is not treated as a leftover', () => {
  const dir = setup(['BatchOfUpgrade_1_2_3.log']);
  assert.deepEqual(staleLogNames(dir, Date.now(), 60 * 60 * 1000), []);
});

test('an old log file is a leftover and is removed', () => {
  const dir = setup(['BatchOfUpgrade_1_2_3.log']);
  const file = makeOld(dir, 'BatchOfUpgrade_1_2_3.log');
  assert.deepEqual(staleLogNames(dir, Date.now(), 60 * 60 * 1000), ['BatchOfUpgrade_1_2_3.log']);
  assert.deepEqual(cleanupStaleLogs(dir, Date.now(), 60 * 60 * 1000), ['BatchOfUpgrade_1_2_3.log']);
  assert.ok(!fs.existsSync(file));
});

test('a leftover of the previous product name is still removed', () => {
  const dir = setup(['UpgradeKit_1_2_3.log']);
  const file = makeOld(dir, 'UpgradeKit_1_2_3.log');
  assert.deepEqual(staleLogNames(dir, Date.now(), 60 * 60 * 1000), ['UpgradeKit_1_2_3.log']);
  assert.deepEqual(cleanupStaleLogs(dir, Date.now(), 60 * 60 * 1000), ['UpgradeKit_1_2_3.log']);
  assert.ok(!fs.existsSync(file));
});

test('files that are not ours are never touched', () => {
  const dir = setup(['important.log', 'BatchOfUpgrade_1_2_3.log']);
  makeOld(dir, 'BatchOfUpgrade_1_2_3.log');
  cleanupStaleLogs(dir, Date.now(), 60 * 60 * 1000);
  assert.ok(fs.existsSync(path.join(dir, 'important.log')));
  assert.ok(!fs.existsSync(path.join(dir, 'BatchOfUpgrade_1_2_3.log')));
});

test('a missing directory is not an error', () => {
  assert.deepEqual(staleLogNames(path.join(WORK, 'does-not-exist')), []);
  assert.deepEqual(cleanupStaleLogs(path.join(WORK, 'does-not-exist')), []);
});

test('the scratch directory is removed again', () => {
  fs.rmSync(WORK, { recursive: true, force: true });
  assert.ok(!fs.existsSync(WORK));
});
