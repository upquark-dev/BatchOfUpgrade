/**
 * Deterministic validation of the in-app upgrade runner.
 *
 * The runner executes what the generated .bat would execute - the argv comes
 * from the same spec (commands.ts), so the tests pin down that:
 *   * the runner uses exactly the spec's argv (no second copy of a command);
 *   * npm goes through a shell (it is a .cmd shim), winget and python do not;
 *   * an exit code other than 0 is a failure - including the NEGATIVE code
 *     winget reports when it has no installer (-1978335212);
 *   * a cancelled run stops and reports the remaining packages as cancelled,
 *     not as failed.
 *
 * The spawn is faked here, so no test ever installs anything. The REAL
 * execution is proved by app/scripts/verify-runner.mjs.
 *
 * Run from the project root:  cd app && npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { upgradeArgs } from '../src/main/commands.js';
import {
  buildRunItems,
  executableFor,
  runItems,
  type RunEvent,
  type RunItem,
  type SpawnFn,
} from '../src/main/runner.js';
import type { Package } from '../src/main/packages.js';

const wingetPkg: Package = {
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

/** A child process that behaves like the one the runner expects. */
function fakeProcess(opts: {
  stdout?: string[];
  stderr?: string[];
  code?: number | null;
  error?: Error;
} = {}) {
  const proc = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
    kill: () => boolean;
  };
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.kill = () => true;
  setTimeout(() => {
    for (const line of opts.stdout ?? []) proc.stdout.emit('data', Buffer.from(`${line}\n`));
    for (const line of opts.stderr ?? []) proc.stderr.emit('data', Buffer.from(`${line}\n`));
    if (opts.error) proc.emit('error', opts.error);
    else proc.emit('close', opts.code === undefined ? 0 : opts.code);
  }, 0);
  return proc;
}

function item(key: string): RunItem {
  return {
    key,
    kind: 'winget',
    label: key,
    exe: 'echo',
    argv: ['hello'],
    shell: false,
    command: 'echo hello',
  };
}

test('the runner uses exactly the argv of the command spec', () => {
  for (const pkg of [wingetPkg, npmPkg, pipPkg]) {
    const [run] = buildRunItems([pkg]);
    assert.deepEqual(run.argv, upgradeArgs(pkg.kind, 'silent', pkg), `${pkg.kind} argv`);
    assert.equal(run.exe, executableFor(pkg));
    assert.equal(run.key, pkg.key);
  }
});

test('npm goes through a shell, winget and python do not', () => {
  const [w] = buildRunItems([wingetPkg]);
  const [n] = buildRunItems([npmPkg]);
  const [p] = buildRunItems([pipPkg]);
  assert.equal(w.shell, false);
  assert.equal(n.shell, true);
  assert.equal(p.shell, false);
  assert.equal(w.exe, 'winget');
  assert.equal(n.exe, 'npm');
  assert.equal(p.exe, 'py');
});

test('the winget command keeps the flags of the silent spec', () => {
  const [run] = buildRunItems([wingetPkg]);
  assert.ok(run.argv.includes('--exact'));
  assert.ok(run.argv.includes('--silent'));
  assert.ok(run.argv.includes('--accept-package-agreements'));
  assert.equal(run.argv[run.argv.indexOf('--id') + 1], 'Apple.Bonjour');
});

test('a successful run counts every package and streams its output', async () => {
  const events: RunEvent[] = [];
  const spawnFn: SpawnFn = () => fakeProcess({ stdout: ['installing...'], code: 0 });
  const summary = await runItems([item('a'), item('b')], {
    onEvent: (e) => events.push(e),
    spawnFn,
  });
  assert.deepEqual(summary, { ok: 2, failed: 0, cancelled: 0, total: 2 });
  const outputs = events.filter((e) => e.type === 'output');
  assert.equal(outputs.length, 2);
  assert.equal((outputs[0] as { text: string }).text, 'installing...');
  const starts = events.filter((e) => e.type === 'start');
  assert.equal((starts[0] as { index: number }).index, 1);
  assert.equal((starts[1] as { index: number }).index, 2);
});

test('an exit code other than 0 is a failure - also a NEGATIVE one', async () => {
  const events: RunEvent[] = [];
  const summary = await runItems([item('a')], {
    onEvent: (e) => events.push(e),
    // winget reports -1978335212 when it has no installer: "greater than 0"
    // would count that broken upgrade as a success
    spawnFn: () => fakeProcess({ code: -1978335212 }),
  });
  assert.deepEqual(summary, { ok: 0, failed: 1, cancelled: 0, total: 1 });
  const done = events.find((e) => e.type === 'done') as { ok: boolean; code: number };
  assert.equal(done.ok, false);
  assert.equal(done.code, -1978335212);
});

test('a process that cannot be started is a failure with the reason', async () => {
  const events: RunEvent[] = [];
  const summary = await runItems([item('a')], {
    onEvent: (e) => events.push(e),
    spawnFn: () => fakeProcess({ error: new Error('spawn winget ENOENT') }),
  });
  assert.deepEqual(summary, { ok: 0, failed: 1, cancelled: 0, total: 1 });
  const done = events.find((e) => e.type === 'done') as { error: string };
  assert.ok(done.error.includes('ENOENT'), done.error);
});

test('a cancelled run reports the remaining packages as cancelled', async () => {
  let cancelled = false;
  const events: RunEvent[] = [];
  const summary = await runItems([item('a'), item('b'), item('c')], {
    onEvent: (e) => {
      events.push(e);
      // the user hits "stop" right after the first package is done
      if (e.type === 'done' && e.ok) cancelled = true;
    },
    isCancelled: () => cancelled,
    spawnFn: () => fakeProcess({ code: 0 }),
  });
  assert.deepEqual(summary, { ok: 1, failed: 0, cancelled: 2, total: 3 });
  const done = events.filter((e) => e.type === 'done') as Array<{
    key: string;
    ok: boolean;
    cancelled: boolean;
    error: string;
  }>;
  assert.equal(done.length, 3);
  assert.equal(done[0].ok, true);
  assert.equal(done[1].cancelled, true);
  assert.equal(done[1].ok, false);
  assert.ok(done[1].error.includes('取消'), done[1].error);
  assert.equal(done[2].cancelled, true);
});

test('a run that is cancelled before it starts executes nothing', async () => {
  let spawned = 0;
  const summary = await runItems([item('a'), item('b')], {
    onEvent: () => undefined,
    isCancelled: () => true,
    spawnFn: () => {
      spawned += 1;
      return fakeProcess({ code: 0 });
    },
  });
  assert.equal(spawned, 0);
  assert.deepEqual(summary, { ok: 0, failed: 0, cancelled: 2, total: 2 });
});

test('the summary is the last event', async () => {
  const events: RunEvent[] = [];
  await runItems([item('a')], {
    onEvent: (e) => events.push(e),
    spawnFn: () => fakeProcess({ code: 0 }),
  });
  assert.equal(events[events.length - 1].type, 'summary');
});

test('the packages of all three sources keep their own interpreter', () => {
  const items = buildRunItems([wingetPkg, npmPkg, pipPkg]);
  assert.equal(items.length, 3);
  assert.equal(items[2].exe, 'py');
  assert.equal(items[2].argv[0], '-3.15');
  assert.deepEqual(items[2].argv.slice(0, 4), ['-3.15', '-m', 'pip', 'install']);
});
