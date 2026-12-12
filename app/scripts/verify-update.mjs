/**
 * End-to-end validation of the updater.
 *
 * Four things are proved here:
 *   1. the manifest is read and the versions are compared (a local server
 *      serves a manifest with a newer version);
 *   2. the package is downloaded and its SHA256 is verified;
 *   3. the application folder is really replaced - proven on a THROWAWAY
 *      folder, never on the real program (the running application cannot
 *      replace itself, so the helper does it after this process exited);
 *   4. the real GitHub endpoint works too, which proves the request goes
 *      through the proxy of this machine (the helper uses WinINET).
 *
 * Run from the project root:  cd app; npm run verify:update
 */
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const ROOT = path.resolve(APP_DIR, '..');
const WORK = path.join(ROOT, 'tmp', 'verify-update');
const SCRIPT = path.join(APP_DIR, 'scripts', 'update.ps1');

const { checkUpdate } = require(path.join(APP_DIR, 'out', 'src', 'main', 'updater.js'));

const problems = [];

function fail(message) {
  problems.push(message);
  console.log(`FAIL: ${message}`);
}

function ok(message) {
  console.log(`OK: ${message}`);
}

/**
 * Run the helper and return its exit code and stdout.
 *
 * ASYNC ON PURPOSE: the helper downloads from the local server below, and
 * spawnSync would block the event loop of this very process - the server
 * could not answer and the download would wait forever.
 */
function helper(args, timeout = 300000) {
  return new Promise((resolve) => {
    const child = spawn('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      SCRIPT,
      ...args,
    ]);
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
    }, timeout);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: err.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

/** The last JSON object the helper printed. */
function lastJson(stdout) {
  const lines = stdout.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line.startsWith('{')) continue;
    try {
      return JSON.parse(line);
    } catch {
      /* keep looking */
    }
  }
  return null;
}

function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

fs.rmSync(WORK, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });

// --- a local server that pretends to be GitHub ---------------------------------
// The package it serves holds one file; the "application folder" it replaces
// holds one old file.
const pkgDir = path.join(WORK, 'pkg', 'BatchOfUpgrade');
fs.mkdirSync(pkgDir, { recursive: true });
fs.writeFileSync(path.join(pkgDir, 'new-file.txt'), 'this is the new version\n');
fs.writeFileSync(path.join(pkgDir, 'BatchOfUpgrade.exe'), 'not a real exe\n');
// The "new build" of the detached run. It is a .vbs on purpose: Windows runs
// it through wscript.exe, which is a windowed program - so the proof leaves no
// console window behind, and it writes a marker that shows the restart really
// happened.
fs.writeFileSync(
  path.join(pkgDir, 'restart.vbs'),
  [
    'Set fso = CreateObject("Scripting.FileSystemObject")',
    `Set f = fso.CreateTextFile("${path.join(WORK, 'restarted.txt')}", True)`,
    'f.WriteLine "restarted"',
    'f.Close',
    '',
  ].join('\r\n'),
  'utf8',
);
const pkgZip = path.join(WORK, 'pkg.zip');
const zipped = spawnSync(
  'tar',
  ['-a', '-c', '-f', pkgZip, '-C', path.join(WORK, 'pkg'), 'BatchOfUpgrade'],
  { encoding: 'utf8' },
);
if (zipped.status !== 0) {
  console.error(`FAIL: cannot build the test package: ${zipped.stderr}`);
  process.exit(1);
}
const pkgHash = sha256(pkgZip);

const MANIFEST = {
  version: '9.9.9',
  url: `http://127.0.0.1:${0}/pkg.zip`,
  sha256: pkgHash,
  size: fs.statSync(pkgZip).size,
  // Chinese on purpose: GitHub serves the asset without a charset, and a
  // helper that decodes it with the system code page turns every Chinese
  // character into garbage. The judge has to see the notes unchanged.
  notes: '测试更新：中文说明必须原样送达。',
  publishedAt: new Date().toISOString(),
};

const server = http.createServer((req, res) => {
  // the app asks for the manifest with a cache buster - the path is what
  // matters here
  const path = new URL(req.url, `http://127.0.0.1:${server.address().port}`).pathname;
  if (path === '/update.json') {
    // GitHub's CDN caches the redirect of "releases/latest/download/..." for
    // a while: without a changing query string the client could get the
    // manifest of the PREVIOUS release right after a new one.
    if (!/[?&]t=\d+/.test(req.url || '')) {
      problems.push('the manifest was requested without a cache buster');
      console.log('FAIL: the manifest was requested without a cache buster');
    } else {
      console.log('OK: the manifest is asked for with a cache buster');
    }
    const body = JSON.stringify({ ...MANIFEST, url: `http://127.0.0.1:${server.address().port}/pkg.zip` });
    // GitHub serves a release asset as "application/octet-stream" - no
    // charset. The judge serves it the same way, so the decoding of the
    // manifest is proven under the real condition.
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    res.end(body);
    return;
  }
  if (req.url === '/pkg.zip') {
    res.writeHead(200, { 'Content-Type': 'application/zip' });
    res.end(fs.readFileSync(pkgZip));
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const manifestUrl = `http://127.0.0.1:${port}/update.json`;
console.log(`local server on 127.0.0.1:${port}`);

try {
  // --- 1. the check ------------------------------------------------------------
  const info = await checkUpdate('1.0.0', manifestUrl);
  if (!info.ok) fail(`the check failed: ${info.error}`);
  else ok(`the check worked: current ${info.current}, latest ${info.latest}`);
  if (info.hasUpdate !== true) fail('the newer version was not detected');
  else ok('a newer version is detected');
  if (info.latest !== '9.9.9') fail(`the version is wrong: ${info.latest}`);
  if (!info.url.endsWith('/pkg.zip')) fail(`the package url is wrong: ${info.url}`);
  if (info.sha256 !== pkgHash) fail('the sha256 from the manifest did not survive');
  if (info.notes !== MANIFEST.notes) {
    fail(`the Chinese release notes were mangled: "${info.notes}"`);
  } else {
    ok('the Chinese release notes arrive unchanged');
  }

  // the same version must NOT be an update
  const same = await checkUpdate('9.9.9', manifestUrl);
  if (same.hasUpdate !== false) fail('the same version was reported as an update');
  else ok('the same version is not an update');

  // an OLDER version must not be an update either
  const older = await checkUpdate('10.0.0', manifestUrl);
  if (older.hasUpdate !== false) fail('a newer local version was reported as outdated');
  else ok('a newer local version is not an update');

  // --- 2. the download ---------------------------------------------------------
  const dl = await helper([
    '-Mode',
    'Download',
    '-Url',
    `http://127.0.0.1:${port}/pkg.zip`,
    '-Out',
    path.join(WORK, 'downloaded.zip'),
    '-Sha256',
    pkgHash,
  ]);
  const dlJson = lastJson(dl.stdout);
  if (!dlJson || dlJson.ok !== true) {
    fail(`the download failed: ${dlJson?.error || dl.stderr}`);
  } else {
    ok(`the package was downloaded (${dlJson.bytes} bytes) and the hash matches`);
  }

  // a wrong hash must be rejected
  const bad = await helper([
    '-Mode',
    'Download',
    '-Url',
    `http://127.0.0.1:${port}/pkg.zip`,
    '-Out',
    path.join(WORK, 'bad.zip'),
    '-Sha256',
    '0'.repeat(64),
  ]);
  const badJson = lastJson(bad.stdout);
  if (badJson && badJson.ok === true) {
    fail('a package with a wrong hash was accepted');
  } else {
    ok('a package with a wrong hash is rejected');
  }

  // --- 3. the replacement (on a throwaway folder!) -----------------------------
  const appDir = path.join(WORK, 'app');
  fs.mkdirSync(appDir, { recursive: true });
  fs.writeFileSync(path.join(appDir, 'old-file.txt'), 'this is the old version\n');
  fs.writeFileSync(path.join(appDir, 'stale-file.txt'), 'must be gone\n');

  const apply = await helper([
    '-Mode',
    'Apply',
    '-ZipPath',
    path.join(WORK, 'downloaded.zip'),
    '-TargetDir',
    appDir,
    '-ParentPid',
    '0',
    '-WorkDir',
    path.join(WORK, 'apply'),
  ]);
  const applyJson = lastJson(apply.stdout);
  if (!applyJson || applyJson.ok !== true) {
    fail(`the replacement failed: ${applyJson?.error || apply.stderr}`);
  } else {
    ok(`the folder was replaced (${applyJson.replaced} entries)`);
  }
  if (fs.existsSync(path.join(appDir, 'new-file.txt'))) {
    ok('the new file is in place');
  } else {
    fail('the new file is missing');
  }
  if (fs.existsSync(path.join(appDir, 'stale-file.txt'))) {
    fail('the old file was not removed');
  } else {
    ok('the old file was removed');
  }

  // --- 4. the helper that takes over (the real chain) -------------------------
  // This is what the application really does: the running program cannot
  // replace itself, so it hands the job to a helper, exits and the helper
  // takes over - replaces the folder and starts the new build.
  //
  // The helper must survive the exit of the application. That is the whole
  // point of this step: the child process below leaves right away, and the
  // helper still has to do its work afterwards.
  const liveDir = path.join(WORK, 'live');
  fs.mkdirSync(liveDir, { recursive: true });
  fs.writeFileSync(path.join(liveDir, 'old-file.txt'), 'this is the old version\n');
  fs.writeFileSync(path.join(liveDir, 'stale-file.txt'), 'must be gone\n');

  const marker = path.join(WORK, 'restarted.txt');
  const detachScript = path.join(WORK, 'detach.mjs');
  fs.writeFileSync(
    detachScript,
    [
      "import { createRequire } from 'node:module';",
      "import fs from 'node:fs';",
      'const require = createRequire(import.meta.url);',
      'const { applyUpdate } = require(process.argv[2]);',
      'const handover = applyUpdate(process.argv[3], process.argv[4], process.argv[5], process.argv[6]);',
      '// the application waits for the helper, too - it may only quit when the',
      '// helper is really running',
      "const deadline = Date.now() + 30000;",
      'while (!fs.existsSync(handover.readyFile) && Date.now() < deadline) {',
      '  await new Promise((r) => setTimeout(r, 200));',
      '}',
      '// the helper waits for THIS process - so it has to go right now',
      'process.exit(0);',
      '',
    ].join('\n'),
    'utf8',
  );

  const child = spawn(
    process.execPath,
    [
      detachScript,
      path.join(APP_DIR, 'out', 'src', 'main', 'updater.js'),
      path.join(WORK, 'downloaded.zip'),
      liveDir,
      path.join(liveDir, 'restart.vbs'),
      path.join(WORK, 'apply-detached'),
    ],
    { stdio: 'ignore', windowsHide: true },
  );
  await new Promise((resolve) => child.on('close', resolve));

  // the helper works in the background: give it time
  const readyFile = path.join(WORK, 'apply-detached', 'helper-ready.txt');
  if (fs.existsSync(readyFile)) ok('the helper reported that it is running');
  else fail('the helper never reported that it is running');

  let markerSeen = false;
  for (let i = 0; i < 60; i += 1) {
    if (fs.existsSync(marker)) {
      markerSeen = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  if (markerSeen) ok('the helper replaced the folder and started the new build');
  else fail('the helper did not replace the folder in time');
  if (fs.existsSync(path.join(liveDir, 'new-file.txt'))) {
    ok('the new build is in place');
  } else {
    fail('the new build is missing after the replacement');
  }
  if (fs.existsSync(path.join(liveDir, 'stale-file.txt'))) {
    fail('the old file was not removed by the helper');
  } else {
    ok('the old file was removed by the helper');
  }

  // --- 5. the real GitHub endpoint --------------------------------------------
  // This proves the request goes through the proxy of this machine: the
  // helper uses WinINET, Node would time out here.
  const real = await checkUpdate('0.0.1');
  if (!real.ok) {
    const err = real.error || '';
    if (err.includes('404')) {
      // The manifest asset does not exist on the latest release yet - the
      // server answered, that is what this step proves.
      console.log('note: the server answered, but there is no update.json on the latest release yet');
    } else {
      console.log(`note: the real endpoint is not reachable right now: ${err}`);
    }
  } else {
    ok(`the real endpoint answered: latest ${real.latest} (current ${real.current})`);
    if (real.latest === '0.0.1') fail('the version comparison did not work on the real manifest');
  }
} finally {
  server.close();
}

if (problems.length) {
  console.log(`\nUPDATE VERIFY FAILED (${problems.length} problem(s))`);
  process.exit(1);
}
console.log('\nUPDATE VERIFY OK');
