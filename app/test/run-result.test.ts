/**
 * The result dialog of an in-app upgrade.
 *
 * The point of the dialog: after a run the failures used to live only in the
 * log panel - the user had to scroll through the output to find out WHICH
 * packages did not make it. The dialog names them, one per line, with the
 * reason.
 *
 * The function is pure, so the wording is pinned down here; the REAL dialog
 * (and the whole chain up to it) is proved by app/scripts/verify-failures.mjs.
 *
 * Run from the project root:  cd app && npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { runResultDialog } from '../src/main/runResult.js';

const counts = { ok: 2, failed: 2, cancelled: 1, total: 5 };

test('the dialog names every failed package with its reason', () => {
  const box = runResultDialog(
    counts,
    [
      { label: 'ghost-pkg', error: '退出码 1' },
      { label: 'other-pkg', error: '磁盘空间不足，装不下这个包' },
    ],
    'zh',
  );
  assert.equal(box.type, 'warning');
  assert.equal(box.title, '升级结束');
  assert.match(box.message, /成功 2/);
  assert.match(box.message, /失败 2/);
  assert.match(box.message, /取消 1/);
  assert.match(box.message, /共 5/);
  const lines = box.detail.split('\n');
  assert.equal(lines.length, 2, box.detail);
  assert.match(lines[0], /ghost-pkg/);
  assert.match(lines[0], /退出码 1/);
  assert.match(lines[1], /other-pkg/);
  assert.match(lines[1], /磁盘空间不足/);
});

test('a run without a single failure says so', () => {
  const box = runResultDialog({ ok: 3, failed: 0, cancelled: 0, total: 3 }, [], 'zh');
  assert.equal(box.type, 'info');
  assert.equal(box.detail, '没有失败的对象。');
  assert.deepEqual(box.buttons, ['确定']);
});

test('the English wording names the failures as well', () => {
  const box = runResultDialog(
    { ok: 0, failed: 1, cancelled: 0, total: 1 },
    [{ label: 'ghost-pkg', error: 'exit code 1' }],
    'en',
  );
  assert.equal(box.title, 'Upgrade finished');
  assert.match(box.message, /0 succeeded, 1 failed/);
  assert.match(box.detail, /ghost-pkg/);
  assert.match(box.detail, /exit code 1/);
});

test('the dialog has exactly one button - the user only acknowledges it', () => {
  const box = runResultDialog(counts, [{ label: 'x', error: 'y' }], 'zh');
  assert.equal(box.buttons.length, 1);
});
