/**
 * Deterministic validation of the plain language explanation of pip failures.
 *
 * pip reports precisely but technically. The most common failure of an
 * upgrade is a dependency without a distribution for the running Python
 * version - the raw text is:
 *
 *   ERROR: Could not find a version that satisfies the requirement onnxruntime
 *          (from pymupdf) (from versions: none)
 *   ERROR: No matching distribution found for onnxruntime (from pymupdf)
 *
 * The samples below are REAL pip output (measured on this machine), not
 * invented: the explanation must survive exactly this wording.
 *
 * Run from the project root:  cd app && npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { explainPipFailure } from '../src/main/pipError.js';
import { buildRunItems, runItems, type RunEvent, type SpawnFn } from '../src/main/runner.js';
import type { Package } from '../src/main/packages.js';

/** Real pip output: a dependency without a distribution for this Python. */
const REAL_MISSING_DEPENDENCY = [
  'ERROR: Could not find a version that satisfies the requirement onnxruntime (from pymupdf) (from versions: none)',
  'ERROR: No matching distribution found for onnxruntime (from pymupdf)',
].join('\n');

test('a dependency without a distribution is explained', () => {
  const message = explainPipFailure(REAL_MISSING_DEPENDENCY, { pythonLabel: 'Python 3.15' });
  assert.match(message, /onnxruntime/, 'the missing dependency is named');
  assert.match(message, /pymupdf/, 'the package that needs it is named');
  assert.match(message, /Python 3\.15/, 'the environment is named');
  assert.doesNotMatch(message, /ERROR:/, 'pip raw wording is replaced, not repeated');
});

test('the explanation works without an environment label', () => {
  const message = explainPipFailure(REAL_MISSING_DEPENDENCY);
  assert.match(message, /onnxruntime/);
  assert.ok(message.length > 10);
});

test('a version that does not exist is explained', () => {
  const message = explainPipFailure(
    'ERROR: Could not find a version that satisfies the requirement pymupdf==99.99.99 (from versions: none)',
  );
  assert.match(message, /pymupdf==99\.99\.99/);
});

test('a package that does not exist is not mistaken for a missing dependency', () => {
  // "(from versions: none)" is NOT a dependency - the package itself is gone.
  const message = explainPipFailure(
    'ERROR: Could not find a version that satisfies the requirement batchofupgrade-nonexistent==1.0.0 (from versions: none)',
  );
  assert.match(message, /源里找不到/);
  assert.doesNotMatch(message, /依赖/, 'it is not a dependency problem');
});

test('an externally managed environment is explained', () => {
  // Real output of the uv managed interpreter (PEP 668).
  const message = explainPipFailure(
    [
      'error: externally-managed-environment',
      '',
      '× This environment is externally managed',
      '╰─> This Python installation is managed by uv and should not be modified.',
    ].join('\n'),
  );
  assert.match(message, /PEP 668|外部管理/);
  assert.match(message, /--break-system-packages|虚拟环境/);
});

test('a dependency conflict is explained', () => {
  const message = explainPipFailure(
    'ERROR: Cannot install foo 1.0 and bar 2.0 because these package versions have conflicting dependencies.',
  );
  assert.match(message, /依赖冲突/);
  assert.match(message, /foo/);
  assert.match(message, /bar/);
});

test('a missing compiler toolchain is explained', () => {
  const message = explainPipFailure('ERROR: Failed building wheel for somepkg');
  assert.match(message, /somepkg/);
  assert.match(message, /编译工具链/);
});

test('a full disk and a missing permission are explained', () => {
  assert.match(explainPipFailure('ERROR: No space left on device'), /磁盘空间/);
  assert.match(
    explainPipFailure("ERROR: Could not install packages due to an OSError: [Errno 13] Permission denied: 'x'"),
    /权限不足/,
  );
});

test('unknown output keeps pip own wording', () => {
  assert.equal(explainPipFailure('some unrelated output'), '');
  assert.equal(explainPipFailure(''), '');
});

test('the runner explains a failed pip upgrade in the log', async () => {
  const pipPkg: Package = {
    kind: 'pip',
    key: 'pip:py-3.15::pymupdf',
    id: 'pymupdf',
    name: 'pymupdf',
    current: '1.28.2',
    latest: '2.2',
    detail: 'Python 3.15',
    env: 'py-3.15',
    envExe: 'py',
    envArg: '-3.15',
  };

  const [runItem] = buildRunItems([pipPkg]);
  assert.equal(runItem.envLabel, 'Python 3.15');

  const spawnFn: SpawnFn = () => {
    const proc = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      kill: () => boolean;
    };
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.kill = () => true;
    setTimeout(() => {
      proc.stderr.emit('data', Buffer.from(`${REAL_MISSING_DEPENDENCY}\n`));
      proc.emit('close', 1);
    }, 0);
    return proc;
  };

  const events: RunEvent[] = [];
  await runItems([runItem], { onEvent: (e) => events.push(e), spawnFn });

  const done = events.find((e) => e.type === 'done');
  assert.ok(done && done.type === 'done');
  assert.equal(done.ok, false);
  assert.match(done.error, /onnxruntime/, 'the failure carries the explanation');
  assert.match(done.error, /Python 3\.15/);
});

test('a failed winget upgrade is not touched by the pip explanation', async () => {
  const wingetPkg: Package = {
    kind: 'winget',
    key: 'winget:Apple.Bonjour',
    id: 'Apple.Bonjour',
    name: 'Bonjour',
    current: '3.0.0.10',
    latest: '3.1.0.1',
    detail: 'winget',
  };
  const [runItem] = buildRunItems([wingetPkg]);
  const spawnFn: SpawnFn = () => {
    const proc = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      kill: () => boolean;
    };
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.kill = () => true;
    setTimeout(() => {
      proc.stderr.emit('data', Buffer.from(`${REAL_MISSING_DEPENDENCY}\n`));
      proc.emit('close', 1);
    }, 0);
    return proc;
  };
  const events: RunEvent[] = [];
  await runItems([runItem], { onEvent: (e) => events.push(e), spawnFn });
  const done = events.find((e) => e.type === 'done');
  assert.ok(done && done.type === 'done');
  assert.equal(done.error, '', 'no pip explanation for another source');
});
