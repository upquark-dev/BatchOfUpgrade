/**
 * Deterministic validation of the npm source parser.
 *
 * The input sample is a real-shaped `npm outdated --global --json` payload.
 *
 * Run from the project root:  cd app && npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNpmOutdated } from '../src/main/npm.js';

const SAMPLE = JSON.stringify({
  typescript: { current: '5.8.0', wanted: '5.9.3', latest: '5.9.3' },
  vite: { current: '5.4.0', wanted: '5.4.0', latest: '6.0.0' },
  'not-installed': { current: 'MISSING', wanted: '1.0.0', latest: '1.0.0' },
});

test('npm outdated entries become packages', () => {
  const packages = parseNpmOutdated(SAMPLE);
  assert.equal(packages.length, 2);
  assert.deepEqual(packages[0], {
    kind: 'npm',
    key: 'npm:typescript',
    id: 'typescript',
    name: 'typescript',
    current: '5.8.0',
    latest: '5.9.3',
    detail: 'global',
  });
});

test('packages that are not installed (MISSING) are skipped', () => {
  assert.ok(!parseNpmOutdated(SAMPLE).some((p) => p.id === 'not-installed'));
});

test('wanted is used when the registry has no newer latest', () => {
  const packages = parseNpmOutdated(JSON.stringify({ a: { current: '1.0.0', wanted: '1.1.0' } }));
  assert.equal(packages[0].latest, '1.1.0');
});

test('empty output means nothing is outdated', () => {
  assert.deepEqual(parseNpmOutdated(''), []);
  assert.deepEqual(parseNpmOutdated('   '), []);
  assert.deepEqual(parseNpmOutdated('{}'), []);
});

test('broken output is reported instead of silently ignored', () => {
  assert.throws(() => parseNpmOutdated('not json'));
});
