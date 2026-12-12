/**
 * Real-execution validation of the plain language explanation of pip failures.
 *
 * A unit test can only prove that the patterns match a stored sample. This
 * judge runs a REAL pip that really fails and feeds its real output into the
 * explanation - the whole chain is checked: pip's wording -> the plain
 * language message the log panel shows.
 *
 * It runs a package that cannot exist, so nothing is ever installed
 * ("--dry-run" for the direct call, and the package name does not exist at
 * all for the runner test).
 *
 * Run from the project root:  cd app; npm run verify:pipfail
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');

const { explainPipFailure } = require(path.join(APP_DIR, 'out', 'src', 'main', 'pipError.js'));
const { buildRunItems, runItems } = require(path.join(APP_DIR, 'out', 'src', 'main', 'runner.js'));

const problems = [];
const notes = [];

function fail(message) {
  problems.push(message);
  console.log(`FAIL: ${message}`);
}

function ok(message) {
  console.log(`OK: ${message}`);
}

/** A package name that cannot exist - nothing is ever installed. */
const GHOST = 'batchofupgrade-nonexistent-pkg-9f3a2b';

/** The Python interpreter of this machine. */
function findPython() {
  const candidates = [
    { cmd: 'py', args: ['-3'] },
    { cmd: 'python', args: [] },
    { cmd: 'python3', args: [] },
  ];
  for (const c of candidates) {
    const res = spawnSync(c.cmd, [...c.args, '--version'], { encoding: 'utf8' });
    if (!res.error && res.status === 0) {
      const version = `${res.stdout || ''}${res.stderr || ''}`.trim();
      return { ...c, version };
    }
  }
  return null;
}

const python = findPython();
if (!python) {
  console.error('FAIL: no Python interpreter found on this machine');
  process.exit(1);
}
ok(`python: ${python.cmd} ${python.args.join(' ')} (${python.version})`);

/** Run pip and return its exit code and its whole output. */
function pip(args, timeout = 300000) {
  const res = spawnSync(python.cmd, [...python.args, '-m', 'pip', ...args], {
    encoding: 'utf8',
    timeout,
    maxBuffer: 32 * 1024 * 1024,
  });
  return {
    code: res.status,
    out: `${res.stdout || ''}${res.stderr || ''}`,
  };
}

// --- 1. a real pip failure is explained ----------------------------------------
const failed = pip(['install', '--dry-run', '--no-input', `${GHOST}==1.0.0`]);
if (failed.code === 0) {
  fail('the ghost package was "installed" - the test setup is broken');
} else {
  ok(`pip really failed (exit ${failed.code})`);
  const message = explainPipFailure(failed.out, { pythonLabel: python.version });
  if (!message) {
    fail('the real pip output produced NO explanation');
  } else {
    ok(`the explanation: ${message}`);
  }
}

// --- 2. the runner turns the real failure into a message ------------------------
const pkg = {
  kind: 'pip',
  key: `pip:test::${GHOST}`,
  id: GHOST,
  name: GHOST,
  current: '1.0.0',
  latest: '2.0.0',
  detail: python.version,
  env: 'test',
  envExe: python.cmd,
  envArg: python.args.join(' '),
};
const [item] = buildRunItems([pkg]);
const events = [];
await runItems([item], { onEvent: (e) => events.push(e) });
const done = events.find((e) => e.type === 'done');
if (!done || done.type !== 'done') {
  fail('the runner reported no result');
} else if (done.ok) {
  fail('the runner reported the failed upgrade as a success');
} else if (!done.error) {
  fail('the runner reported the failure without an explanation');
} else {
  ok(`the log panel would show: [FAIL] ${done.label}：${done.error}`);
}

// --- 3. the real pymupdf case (only where it reproduces) -----------------------
// pymupdf 2.x needs onnxruntime; where onnxruntime has no distribution for the
// running Python, the upgrade fails with the "dependency" wording. Where the
// environment can install it, this check is skipped - it must not fail.
const pymupdf = pip(['install', '--dry-run', '--no-input', 'pymupdf==2.2']);
if (pymupdf.code !== 0 && /\(from\s+\S+\)/.test(pymupdf.out)) {
  const message = explainPipFailure(pymupdf.out, { pythonLabel: python.version });
  if (message && /onnxruntime|依赖/.test(message)) {
    ok(`the dependency case is explained: ${message}`);
  } else {
    fail(`the dependency case was not explained properly: "${message}"`);
  }
} else {
  notes.push('this environment can install pymupdf 2.2 - the dependency case does not reproduce here');
  console.log(`note: ${notes[notes.length - 1]}`);
}

if (problems.length) {
  console.log(`\nPIP FAILURE VERIFY FAILED (${problems.length} problem(s))`);
  process.exit(1);
}
console.log('\nPIP FAILURE VERIFY OK');
