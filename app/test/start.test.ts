/**
 * The launcher that ships with the green build.
 *
 * A program that was downloaded from the internet carries the "downloaded from
 * the internet" mark. Windows Defender SmartScreen blocks an unsigned program
 * with that mark ("Windows protected your PC"), so the user cannot start the
 * program at all. The launcher removes the mark from the whole folder and
 * then starts the program.
 *
 * Three things are pinned down here:
 *   1. the launcher is pure ASCII with CRLF only - cmd reads a BOM-less
 *      UTF-8 file as ANSI and a Chinese comment would break the parser;
 *   2. it really removes the mark and really starts the program;
 *   3. the portable build carries it next to the executable.
 *
 * Run from the project root:  cd app && npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const APP_DIR = path.resolve(__dirname, '..', '..');
const CMD = path.join(APP_DIR, 'scripts', 'Start.cmd');

test('the launcher exists', () => {
  assert.ok(fs.existsSync(CMD), `the launcher is missing: ${CMD}`);
});

test('the launcher is pure ASCII and uses CRLF only', () => {
  const raw = fs.readFileSync(CMD);
  for (const byte of raw) {
    assert.ok(byte < 128, `the launcher must not contain a non ASCII byte (0x${byte.toString(16)})`);
  }
  const text = raw.toString('latin1');
  const loneLf = (text.match(/(?<!\r)\n/g) || []).length;
  assert.equal(loneLf, 0, 'the launcher must use CRLF only');
  assert.ok(text.includes('\r\n'));
});

test('the launcher removes the download mark and starts the program', () => {
  const text = fs.readFileSync(CMD, 'latin1');
  // Unblock-File is what removes the "downloaded from the internet" mark
  assert.match(text, /Unblock-File/);
  // the mark has to go from the whole folder, not from one file
  assert.match(text, /-Recurse/);
  // and then the program has to start
  assert.match(text, /start\s+""\s+"%BOU_DIR%BatchOfUpgrade\.exe"/);
});

test('the portable build carries the launcher next to the executable', () => {
  const packager = fs.readFileSync(
    path.join(APP_DIR, 'scripts', 'package-portable.mjs'),
    'utf8',
  );
  assert.match(packager, /Start\.cmd/);
  // it belongs in the root of the green folder, next to the exe
  assert.match(packager, /path\.join\(target, 'Start\.cmd'\)/);
});
