/**
 * Deterministic validation of the winget engine (port of tests/test_winget_upgrade.py).
 *
 * Per AGENTS.md: input sample, expected output and pass conditions live in the repo.
 * The input sample is the very same real `winget upgrade` capture the Python
 * version uses - ../tests/fixtures/winget_upgrade_sample.txt - so both engines are
 * proven against identical bytes.
 *
 * Run from the project root:  cd app && npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  applyOnDiskHints,
  findSeparator,
  parseUpgrades,
  splitRow,
  versionKey,
  wingetCandidates,
} from '../src/main/engine.js';

const FIXTURE = path.resolve(
  __dirname,
  '..',
  '..',
  '..',
  'tests',
  'fixtures',
  'winget_upgrade_sample.txt',
);

const SAMPLE = fs.readFileSync(FIXTURE, 'utf8');

test('fixture is the shared real capture (14 packages, 18 lines)', () => {
  assert.equal(SAMPLE.split(/\r?\n/).filter((l) => l.trim()).length, 18);
  assert.equal(parseUpgrades(SAMPLE).length, 14);
});

test('separator line is found under the header', () => {
  assert.equal(findSeparator(SAMPLE.split(/\r?\n/)), 1);
  assert.equal(findSeparator(['no table here']), -1);
});

test('parse_upgrades extracts every column of a normal row', () => {
  const [first] = parseUpgrades(SAMPLE);
  assert.deepEqual(first, {
    kind: 'winget',
    key: 'winget:Apple.Bonjour',
    id: 'Apple.Bonjour',
    name: 'Bonjour',
    current: '3.0.0.10',
    latest: '3.1.0.1',
    detail: 'winget',
  });
});

test('a name containing spaces and a single-space gap still parses', () => {
  const vc = parseUpgrades(SAMPLE).find((u) => u.id === 'Microsoft.VCRedist.2005.x64');
  assert.ok(vc, 'VC++ 2005 row must be found');
  assert.equal(vc.name, 'Microsoft Visual C++ 2005 Redistributable (x64)');
  assert.equal(vc.current, '8.0.56336');
  assert.equal(vc.latest, '8.0.61000');
});

test('an id containing a comma is kept intact', () => {
  const ue = parseUpgrades(SAMPLE).find((u) => u.name === 'UltraEdit');
  assert.ok(ue, 'UltraEdit row must be found');
  assert.equal(ue.id, 'IDMComputerSolutions,Inc.UltraEdit');
});

test('non-ASCII names are preserved', () => {
  const names = parseUpgrades(SAMPLE).map((u) => u.name);
  assert.ok(names.includes('剪映专业版'));
  assert.ok(names.includes('千问办公'));
});

test('summary lines are not treated as packages', () => {
  const upgrades = parseUpgrades(SAMPLE);
  assert.equal(upgrades.length, 14);
  assert.ok(upgrades.every((u) => u.id.includes('.')));
  assert.ok(upgrades.every((u) => u.detail === 'winget'));
  assert.ok(!upgrades.some((u) => u.name.includes('升级可用')));
});

test('split_row returns null for rows with fewer than five fields', () => {
  assert.equal(splitRow('14 升级可用。'), null);
  assert.equal(splitRow('a b c d'), null);
  assert.deepEqual(splitRow('a b c d e'), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(splitRow('a b  c   d e'), ['a', 'b', 'c', 'd', 'e']);
});

test('version_key sorts numerically, not lexicographically', () => {
  const values = ['3.1.0.1', '3.0.0.10', '10.0.0.1'];
  const sorted = [...values].sort((a, b) => {
    const ka = versionKey(a);
    const kb = versionKey(b);
    for (let i = 0; i < Math.max(ka.length, kb.length); i += 1) {
      const x = ka[i] ?? [1, 0, ''];
      const y = kb[i] ?? [1, 0, ''];
      if (x[0] !== y[0]) return x[0] - y[0];
      if (x[1] !== y[1]) return x[1] - y[1];
      if (x[2] !== y[2]) return x[2] < y[2] ? -1 : 1;
    }
    return 0;
  });
  assert.deepEqual(sorted, ['3.0.0.10', '3.1.0.1', '10.0.0.1']);
});

test('winget candidates always include the bare name (App Execution Alias)', () => {
  const candidates = wingetCandidates();
  assert.ok(candidates.includes('winget'));
  assert.equal(new Set(candidates).size, candidates.length);
});

test('the on-disk hint is attached to the matching package only', () => {
  const packages = parseUpgrades(SAMPLE);
  const target = packages.find((p) => p.id === 'Apple.Bonjour');
  assert.ok(target, 'Bonjour row must be found');
  const hints = [{ id: 'Apple.Bonjour', onDiskVersion: '3.1.0', offeredVersion: '3.1.0.1', directory: 'C:\\x' }];

  const patched = applyOnDiskHints(packages, hints);

  const patchedTarget = patched.find((p) => p.id === 'Apple.Bonjour');
  assert.ok(patchedTarget);
  assert.equal(patchedTarget.onDiskVersion, '3.1.0');
  // the package stays an upgrade - the hint is informational only
  assert.equal(patchedTarget.latest, target.latest);
  // every other package is untouched
  for (const p of patched) {
    if (p.id === 'Apple.Bonjour') continue;
    assert.equal(p.onDiskVersion, undefined);
  }
});

test('without a hint the packages are returned unchanged', () => {
  const packages = parseUpgrades(SAMPLE);
  assert.equal(applyOnDiskHints(packages, []), packages);
  assert.ok(packages.every((p) => p.onDiskVersion === undefined));
});
