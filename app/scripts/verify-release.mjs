/**
 * Verify the published GitHub release.
 *
 * A release can LOOK published while the asset is broken: when the upload
 * dies half way, GitHub keeps the asset in the "starter" state - the file
 * shows up in the API with the right size, but downloading it gives a
 * truncated zip. That happened with the 140 MB upload over the local proxy:
 * Node's fetch gave up after 300 seconds without a response header, the
 * connection died, and the asset stayed "starter".
 *
 * This judge checks the state that actually matters:
 *   1. the release for the current version exists and is published;
 *   2. the asset is complete ("uploaded", not "starter");
 *   3. the size on the server equals the local zip;
 *   4. the SHA256 on the server equals the SHA256 of the local zip;
 *   5. the download URL really serves the file.
 *
 * Run from the project root:  cd app; node scripts/verify-release.mjs
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const ROOT = path.resolve(APP_DIR, '..');
const APP_NAME = 'BatchOfUpgrade';

const problems = [];
const notes = [];

function fail(message) {
  problems.push(message);
  console.log(`FAIL: ${message}`);
}

function ok(message) {
  console.log(`OK: ${message}`);
}

/** The version from package.json - the single source of truth. */
const version = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'package.json'), 'utf8')).version;
const tag = `v${version}`;
const assetName = `${APP_NAME}-v${version}-win-x64.zip`;
const localZip = path.join(ROOT, 'tmp', 'release', assetName);

const { owner, repo } = (() => {
  const res = spawnSync('git', ['remote', 'get-url', 'origin'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  const url = (res.stdout || '').trim();
  const m = url.match(/github\.com[/:]([^/]+)\/(.+?)(?:\.git)?$/);
  if (!m) throw new Error(`cannot read the GitHub repository from '${url}'`);
  return { owner: m[1], repo: m[2] };
})();

/** The proxy from the Windows internet settings (host:port), if any. */
function readSystemProxy() {
  const res = spawnSync(
    'reg',
    [
      'query',
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
      '/v',
      'ProxyServer',
    ],
    { encoding: 'utf8' },
  );
  const match = (res.stdout || '').match(/ProxyServer\s+REG_SZ\s+(\S+)/i);
  if (!match) return null;
  const raw = match[1];
  const perScheme = raw.split(';').find((p) => /^https?=/i.test(p));
  const value = perScheme ? perScheme.split('=')[1] : raw;
  return value.includes(':') ? value : null;
}

/** fetch with the system proxy (Node does not pick it up on its own). */
async function apiGet(url) {
  const proxy = readSystemProxy();
  const args = ['--silent', '--show-error', '--location', '--max-time', '120'];
  if (proxy) args.push('--proxy', `http://${proxy}`);
  args.push(url);
  const res = spawnSync('curl.exe', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  if (res.status !== 0) {
    throw new Error(`curl failed (${res.status}): ${(res.stderr || '').slice(0, 300)}`);
  }
  return res.stdout;
}

function sha256(file) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

// --- 1. the release ------------------------------------------------------------
let release;
try {
  release = JSON.parse(
    await apiGet(`https://api.github.com/repos/${owner}/${repo}/releases/tags/${tag}`),
  );
} catch (err) {
  fail(`the release for ${tag} cannot be read: ${err.message}`);
  console.log(`\nRELEASE VERIFY FAILED (${problems.length} problem(s))`);
  process.exit(1);
}

ok(`the release for ${tag} exists: ${release.html_url}`);
if (release.draft) fail('the release is still a draft');
if (release.prerelease) fail('the release is marked as a prerelease');
if (!release.draft && !release.prerelease) ok('the release is published (not a draft, not a prerelease)');

// --- 2. the asset --------------------------------------------------------------
const asset = (release.assets || []).find((a) => a.name === assetName);
if (!asset) {
  fail(`the asset ${assetName} is missing`);
} else {
  ok(`the asset ${assetName} exists (#${asset.id})`);
  if (asset.state !== 'uploaded') {
    // "starter" means: the upload started but never finished - the download
    // would be a truncated zip.
    fail(`the asset is in the state "${asset.state}" - it must be "uploaded"`);
  } else {
    ok('the asset is completely uploaded (state "uploaded")');
  }

  // --- 3./4. against the local zip --------------------------------------------
  if (!fs.existsSync(localZip)) {
    notes.push(`the local zip ${localZip} is missing - size and digest were not compared`);
    console.log(`note: ${notes[notes.length - 1]}`);
  } else {
    const localSize = fs.statSync(localZip).size;
    if (asset.size !== localSize) {
      fail(`the size on the server (${asset.size}) differs from the local zip (${localSize})`);
    } else {
      ok(`the size on the server equals the local zip (${localSize} bytes)`);
    }

    const localDigest = sha256(localZip);
    const serverDigest = String(asset.digest || '').replace(/^sha256:/i, '');
    if (!serverDigest) {
      notes.push('the server does not report a digest - the SHA256 was not compared');
      console.log(`note: ${notes[notes.length - 1]}`);
    } else if (serverDigest.toLowerCase() !== localDigest) {
      fail(`the SHA256 on the server (${serverDigest}) differs from the local zip (${localDigest})`);
    } else {
      ok(`the SHA256 on the server equals the local zip (${localDigest})`);
    }
  }

  // --- 5. the download really serves the file ----------------------------------
  const head = spawnSync(
    'curl.exe',
    [
      '--silent',
      '--show-error',
      '--location',
      '--head',
      '--max-time',
      '120',
      ...(readSystemProxy() ? ['--proxy', `http://${readSystemProxy()}`] : []),
      asset.browser_download_url,
    ],
    { encoding: 'utf8' },
  );
  const status = (head.stdout || '').match(/^HTTP\/[\d.]+\s+(\d+)/m);
  const code = status ? Number(status[1]) : 0;
  if (code === 200) ok(`the download URL answers with 200: ${asset.browser_download_url}`);
  else fail(`the download URL answered with ${code || 'no status'}: ${asset.browser_download_url}`);
}

if (problems.length) {
  console.log(`\nRELEASE VERIFY FAILED (${problems.length} problem(s))`);
  process.exit(1);
}
console.log('\nRELEASE VERIFY OK');
