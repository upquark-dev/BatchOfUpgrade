/**
 * Deterministic validation of the "already on disk" cross-check.
 *
 * The check is informational only: an application that updates ITSELF writes
 * the new version into a version-named subdirectory and never updates the
 * uninstall registry, so winget keeps offering an "upgrade" that is already
 * installed. The module must therefore be conservative - it may miss a case,
 * but it must never flag a package whose install directory has no
 * version-named subdirectory.
 *
 * The fixtures are built inside the project's tmp/ directory, never outside.
 *
 * Run from the project root:  cd app && npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildArpScript,
  compareNumericVersions,
  describeError,
  findOnDiskUpgrades,
  installDirectory,
  nameKey,
  normaliseName,
  numericVersion,
  readArpEntriesWithDiagnostics,
  versionSubdirectories,
  type ArpEntry,
} from '../src/main/installed.js';

const TMP_ROOT = path.resolve(__dirname, '..', '..', '..', 'tmp', 'test-installed');

/** Create a directory below tmp/ and return its absolute path. */
function fixtureDir(...parts: string[]): string {
  const dir = path.join(TMP_ROOT, ...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** A registry entry that only points at an install directory. */
function arp(displayName: string, installLocation: string, extra: Partial<ArpEntry> = {}): ArpEntry {
  return {
    displayName,
    displayVersion: '1.0.0',
    installLocation,
    uninstallString: '',
    ...extra,
  };
}

test('names are compared without case, punctuation and a trailing version', () => {
  assert.equal(normaliseName('Demo App'), 'demoapp');
  assert.equal(normaliseName('Demo.App'), 'demoapp');
  assert.equal(normaliseName('demo app'), 'demoapp');
  // winget often appends the version to the name, the registry usually does not
  assert.equal(nameKey('Demo App 1.2.0'), 'demoapp');
  assert.equal(nameKey('Demo App'), 'demoapp');
  assert.equal(nameKey('Demo App v1.2'), 'demoapp');
  // a name that merely ends in digits inside brackets keeps them
  assert.notEqual(nameKey('Microsoft Visual C++ 2005 Redistributable (x64)'), 'microsoftvisualc');
});

test('only the numeric part of a version-like string is used', () => {
  assert.equal(numericVersion('2.4.2-26120201'), '2.4.2');
  assert.equal(numericVersion('1.2.3'), '1.2.3');
  assert.equal(numericVersion('2026'), null);
  assert.equal(numericVersion('unknown'), null);
});

test('versions are compared numerically, not lexicographically', () => {
  assert.ok(compareNumericVersions('2.10.0', '2.9.0') > 0);
  assert.ok(compareNumericVersions('1.2.3', '1.2.4') < 0);
  assert.equal(compareNumericVersions('1.2', '1.2.0'), 0);
});

test('only version-named subdirectories are taken into account', () => {
  const dir = fixtureDir('version-dirs');
  fs.mkdirSync(path.join(dir, '2.4.2-26120201'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'resources'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'locales'), { recursive: true });
  assert.deepEqual(versionSubdirectories(dir), ['2.4.2-26120201']);
  assert.deepEqual(versionSubdirectories(path.join(dir, 'does-not-exist')), []);
});

test('the install directory comes from the registry location', () => {
  const dir = fixtureDir('install-location');
  assert.equal(installDirectory(arp('Demo App', dir)), dir);
});

test('the install directory is derived from the uninstall string when needed', () => {
  const dir = fixtureDir('uninstall-string');
  const entry = arp('Demo App', '', {
    uninstallString: `"${path.join(dir, 'uninstall.exe')}" /SILENT`,
  });
  assert.equal(installDirectory(entry), dir);
});

test('an MSI entry without a path yields no install directory', () => {
  const entry = arp('Demo App', '', { uninstallString: 'MsiExec.exe /I{1234-5678}' });
  assert.equal(installDirectory(entry), '');
});

test('a package whose offered version is already on disk is flagged', () => {
  const dir = fixtureDir('self-updating');
  fs.mkdirSync(path.join(dir, '1.2.0'), { recursive: true });
  const hints = findOnDiskUpgrades(
    [{ id: 'Demo.DemoApp', name: 'Demo App', latest: '1.2.0' }],
    [arp('Demo App', dir)],
  );
  assert.equal(hints.length, 1);
  assert.equal(hints[0].id, 'Demo.DemoApp');
  assert.equal(hints[0].onDiskVersion, '1.2.0');
  assert.equal(hints[0].offeredVersion, '1.2.0');
  assert.equal(hints[0].directory, dir);
});

test('the version may sit in the registry name instead of the package name', () => {
  const dir = fixtureDir('version-in-name');
  fs.mkdirSync(path.join(dir, '1.2.0'), { recursive: true });
  const hints = findOnDiskUpgrades(
    [{ id: 'Demo.DemoApp', name: 'Demo App', latest: '1.2.0' }],
    [arp('Demo App 1.2.0', dir)],
  );
  assert.equal(hints.length, 1);
});

test('an older version on disk does not flag the package', () => {
  const dir = fixtureDir('older-on-disk');
  fs.mkdirSync(path.join(dir, '1.1.0'), { recursive: true });
  const hints = findOnDiskUpgrades(
    [{ id: 'Demo.DemoApp', name: 'Demo App', latest: '1.2.0' }],
    [arp('Demo App', dir)],
  );
  assert.deepEqual(hints, []);
});

test('a flat install directory is never flagged', () => {
  const dir = fixtureDir('flat-install');
  fs.mkdirSync(path.join(dir, 'resources'), { recursive: true });
  const hints = findOnDiskUpgrades(
    [{ id: 'Demo.DemoApp', name: 'Demo App', latest: '1.2.0' }],
    [arp('Demo App', dir)],
  );
  assert.deepEqual(hints, []);
});

test('a different application with a different name is not matched', () => {
  const dir = fixtureDir('other-app');
  fs.mkdirSync(path.join(dir, '1.2.0'), { recursive: true });
  const hints = findOnDiskUpgrades(
    [{ id: 'Demo.DemoApp', name: 'Demo App', latest: '1.2.0' }],
    [arp('Totally Other App', dir)],
  );
  assert.deepEqual(hints, []);
});

test('a package without a numeric offered version is ignored', () => {
  const dir = fixtureDir('no-numeric-version');
  fs.mkdirSync(path.join(dir, '1.2.0'), { recursive: true });
  const hints = findOnDiskUpgrades(
    [{ id: 'Demo.DemoApp', name: 'Demo App', latest: 'unknown' }],
    [arp('Demo App', dir)],
  );
  assert.deepEqual(hints, []);
});

test('the generated registry script has no trailing comma', () => {
  // A trailing comma in a PowerShell array is a PARSE error ("Missing
  // expression after ','"). The whole dump then fails and the registry read
  // silently returns nothing - the feature never fires.
  const script = buildArpScript('C:\\temp\\arp.json');
  const lines = script.split('\r\n');
  const close = lines.findIndex((l) => l.trim() === ')');
  assert.ok(close > 0, 'the key array must be closed');
  const lastKey = lines[close - 1].trim();
  assert.ok(lastKey.endsWith("'"), `the last key must not end with a comma: ${lastKey}`);
  assert.ok(!lastKey.endsWith(','), `the last key must not end with a comma: ${lastKey}`);
  // all three registry locations are queried
  for (const key of [
    'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ]) {
    assert.ok(script.includes(key), `the script must query ${key}`);
  }
});

test('a failed read is reported instead of being swallowed', () => {
  const err = Object.assign(new Error('Command failed'), {
    stderr: [
      'At C:\\temp\\arp.ps1:4 char:77',
      "+     ...\\Uninstall\\*',",
      "Missing expression after ','.",
    ].join('\n'),
  });
  const text = describeError(err);
  assert.ok(text.includes("Missing expression after ','"), text);
  assert.ok(!/^At\s+\S+:\d+/m.test(text), 'the position line is noise and must be dropped');
});

test('the uninstall registry is really readable on this machine', () => {
  const result = readArpEntriesWithDiagnostics();
  if (result.error) {
    // A restricted environment may block the registry access - but a broken
    // script of our own must never look like "nothing is installed".
    assert.ok(
      !/ParserError|Missing expression/i.test(result.error),
      `the generated script does not parse: ${result.error}`,
    );
    console.log(`skip  the registry is not readable here: ${result.error}`);
    return;
  }
  assert.ok(result.entries.length > 0, 'the registry read returned no entries');
  assert.ok(result.entries.every((e) => e.displayName), 'every entry must have a name');
});
