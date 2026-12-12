#!/usr/bin/env node
/**
 * Publish a GitHub release: zip the green build and upload it as an asset.
 *
 *   dist/BatchOfUpgrade/  ->  tmp/release/BatchOfUpgrade-v<version>-win-x64.zip
 *                          ->  a GitHub release for the current tag
 *
 * The token is taken from GITHUB_TOKEN if it is set, otherwise from the
 * credential store (Git Credential Manager - the browser login the user did
 * once). It is never written to a file and never appears in the command line.
 *
 * Usage: node scripts/release.mjs [--dry-run] [--notes <file>]
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT_ROOT = path.resolve(APP_DIR, '..');
const DIST_DIR = path.join(PROJECT_ROOT, 'dist');
const TMP_DIR = path.join(PROJECT_ROOT, 'tmp', 'release');

const argv = process.argv.slice(2);
const DRY_RUN = argv.includes('--dry-run');
// Only the update manifest is uploaded - the big zip stays as it is. Useful
// when a release exists but its update.json is missing or outdated.
const MANIFEST_ONLY = argv.includes('--manifest-only');
const notesArg = argv.indexOf('--notes');
const NOTES_FILE = notesArg >= 0 ? argv[notesArg + 1] : null;

const APP_NAME = 'BatchOfUpgrade';

/**
 * Make sure the script can reach api.github.com.
 *
 * On this machine the network needs the proxy configured in the Windows
 * internet settings (WinINET). .NET/PowerShell pick it up automatically,
 * Node does not - and the local DNS answers api.github.com with a bogus
 * address, so a direct connection just times out.
 *
 * Therefore: read the system proxy, export it as HTTP_PROXY/HTTPS_PROXY and
 * re-run this script once with NODE_USE_ENV_PROXY=1 (the switch that makes
 * Node's fetch honour those variables).
 */
function ensureNetworkAccess() {
  if (process.env.NODE_USE_ENV_PROXY === '1') return;

  const proxy = readSystemProxy();
  if (!proxy) return;

  const env = {
    ...process.env,
    NODE_USE_ENV_PROXY: '1',
    HTTP_PROXY: process.env.HTTP_PROXY || `http://${proxy}`,
    HTTPS_PROXY: process.env.HTTPS_PROXY || `http://${proxy}`,
  };
  console.log(`[proxy] system proxy ${proxy} - restarting with proxy support`);
  const res = spawnSync(process.execPath, [process.argv[1], ...argv], {
    stdio: 'inherit',
    env,
  });
  process.exit(res.status === null ? 1 : res.status);
}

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
  const text = res.stdout || '';
  if (!/ProxyServer\s+REG_SZ\s+(\S+)/i.test(text)) return null;

  const raw = text.match(/ProxyServer\s+REG_SZ\s+(\S+)/i)[1];
  // The value can be "host:port" or "http=host:port;https=host:port".
  const perScheme = raw.split(';').find((p) => /^https?=/i.test(p));
  const value = perScheme ? perScheme.split('=')[1] : raw;
  return value.includes(':') ? value : null;
}

/**
 * Run a command and return its stdout; throws with the stderr on failure.
 */
function run(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', ...options });
  if (res.error) throw new Error(`${cmd} failed: ${res.error.message}`);
  if (res.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} exited ${res.status}\n${res.stderr || ''}`);
  }
  return (res.stdout || '').trim();
}

/**
 * The GitHub token.
 *
 * Order: the environment first (CI), then the credential store (Git
 * Credential Manager - the browser login the user did once). The token is only
 * ever held in memory.
 *
 * The credential store keeps one entry PER USER NAME, so the query has to
 * carry the account - asking for "github.com" alone finds nothing and git
 * would try to prompt.
 */
function getToken(owner) {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;

  const queries = [
    `protocol=https\nhost=github.com\nusername=${owner}\n\n`,
    'protocol=https\nhost=github.com\n\n',
  ];
  for (const input of queries) {
    const res = spawnSync('git', ['credential', 'fill'], {
      input,
      encoding: 'utf8',
      env: { ...process.env, GCM_INTERACTIVE: 'never' },
    });
    const match = (res.stdout || '').match(/^password=(.+)$/m);
    if (match) return match[1].trim();
  }

  throw new Error(
    'no GitHub token available.\n' +
      'Either sign in once with Git Credential Manager (git push will ask the browser),\n' +
      'or set GITHUB_TOKEN in the environment.',
  );
}

/** owner and repo name from the origin remote. */
function parseRemote() {
  const url = run('git', ['remote', 'get-url', 'origin'], { cwd: PROJECT_ROOT });
  const m = url.match(/github\.com[/:]([^/]+)\/(.+?)(?:\.git)?$/);
  if (!m) throw new Error(`cannot read the GitHub repository from '${url}'`);
  return { owner: m[1], repo: m[2] };
}

/** The version from package.json - the single source of truth. */
function readVersion() {
  const pkg = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'package.json'), 'utf8'));
  return pkg.version;
}

/**
 * The release tag.
 *
 * Derived from the version (the single source of truth) and checked against
 * HEAD: a release must describe the commit that is actually published.
 */
function readTag(version) {
  const tag = `v${version}`;
  const head = run('git', ['rev-parse', 'HEAD'], { cwd: PROJECT_ROOT });
  let tagged = null;
  try {
    tagged = run('git', ['rev-list', '-n', '1', tag], { cwd: PROJECT_ROOT });
  } catch {
    /* the tag does not exist yet */
  }
  if (tagged !== head) {
    throw new Error(
      `the tag ${tag} does not point at HEAD.\n` +
        `  HEAD  = ${head}\n` +
        `  ${tag} = ${tagged || '(missing)'}\n` +
        `Move it first:  git tag -f ${tag} HEAD && git push --force origin ${tag}`,
    );
  }
  return tag;
}

/**
 * Zip the green folder.
 *
 * bsdtar (shipped with Windows 10+) writes the zip directly; the folder is
 * the only entry, so unpacking gives a folder - not loose files.
 */
function makeZip(version) {
  const source = path.join(DIST_DIR, APP_NAME);
  if (!fs.existsSync(source)) {
    throw new Error(`the green build is missing: ${source}\nrun "npm run package" first.`);
  }
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const zip = path.join(TMP_DIR, `${APP_NAME}-v${version}-win-x64.zip`);
  if (fs.existsSync(zip)) fs.unlinkSync(zip);

  console.log(`[1/3] zipping ${APP_NAME} -> ${path.basename(zip)}`);
  run('tar', ['-a', '-c', '-f', zip, '-C', DIST_DIR, APP_NAME], { cwd: PROJECT_ROOT });
  const mb = (fs.statSync(zip).size / (1024 * 1024)).toFixed(1);
  console.log(`      ${mb} MB`);
  return zip;
}

/** Release notes: the file given on the command line, or a short default. */
function buildNotes(version) {
  if (NOTES_FILE) {
    const file = path.resolve(NOTES_FILE);
    if (!fs.existsSync(file)) throw new Error(`notes file not found: ${file}`);
    return fs.readFileSync(file, 'utf8');
  }
  return [
    `BatchOfUpgrade v${version}`,
    '',
    'Windows 下的批量升级脚本生成器：',
    '',
    '- 扫描 winget 桌面包 / 全局 npm 包 / 指定 Python 环境的过期 pip 包',
    '- 勾选后生成带成功失败计数的 .bat（每个来源一个）',
    '- 也可在程序内直接执行升级（需在原生确认框里确认）',
    '- 「本机已有」版本核对提示（仅 winget）',
    '- PyPI 源可切换（官方 / 清华 / 阿里云 / 中科大）',
    '',
    '**绿色便携版**：解压后整个文件夹即程序，目标机无需安装 Node.js / Python。',
    '',
    '解压后双击 `BatchOfUpgrade.exe` 使用。',
    '升级软件通常需要管理员权限，建议右键「以管理员身份运行」生成的 bat。',
  ].join('\n');
}

/**
 * GitHub REST calls.
 *
 * The request goes through the local proxy, and that proxy resets
 * connections now and then (ECONNRESET). A reset must not abort the release -
 * a few attempts with a pause in between do the job.
 */
async function api(token, method, url, body, contentType, attempts = 4) {
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': `${APP_NAME}-release`,
  };
  if (contentType) headers['Content-Type'] = contentType;

  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const res = await fetch(url, { method, headers, body });
      const text = await res.text();
      if (!res.ok) {
        const err = new Error(`${method} ${url} -> ${res.status} ${text.slice(0, 300)}`);
        err.status = res.status;
        throw err;
      }
      return text ? JSON.parse(text) : null;
    } catch (err) {
      // A real answer (4xx, 5xx) is not worth repeating - only a broken
      // connection is.
      if (err && err.status) throw err;
      lastError = err;
      console.log(`      ${method} ${url} failed (${err?.cause?.code || err?.message}) - attempt ${attempt}/${attempts}`);
      await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
  }
  throw lastError;
}

/**
 * Upload the release asset.
 *
 * The big upload goes through curl.exe, not through fetch:
 * Node gives up after 300 seconds without a response header, and a ~140 MB
 * upload through the local proxy needs longer than that. When the connection
 * dies that way, GitHub keeps the asset in the "starter" state - a half
 * finished file that never becomes a download. curl waits as long as it takes.
 *
 * The token never reaches the command line: the Authorization header is piped
 * into curl through stdin ("--header @-").
 */
function uploadWithCurl(token, uploadUrl, assetName, file, contentType = 'application/zip') {
  const proxy = readSystemProxy();
  const url = `${uploadUrl}?name=${encodeURIComponent(assetName)}`;
  const args = ['--fail-with-body', '--silent', '--show-error', '--location', '-X', 'POST'];
  if (proxy) args.push('--proxy', `http://${proxy}`);
  args.push(
    '--header',
    '@-',
    '--header',
    `Content-Type: ${contentType}`,
    '--header',
    'Accept: application/vnd.github+json',
    '--header',
    'X-GitHub-Api-Version: 2022-11-28',
    '--upload-file',
    file,
    url,
  );

  const res = spawnSync('curl.exe', args, {
    input: `Authorization: Bearer ${token}\r\n`,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (res.error) throw new Error(`curl failed: ${res.error.message}`);
  if (res.status !== 0) {
    throw new Error(
      `curl exited ${res.status}\n${(res.stdout || '').slice(0, 500)}\n${(res.stderr || '').slice(0, 500)}`,
    );
  }
  try {
    return JSON.parse(res.stdout);
  } catch {
    throw new Error(`the upload answer is not JSON: ${(res.stdout || '').slice(0, 300)}`);
  }
}

/** Upload the asset - with curl if it is there, otherwise with fetch. */
async function uploadAsset(token, uploadUrl, assetName, file, bytes, contentType = 'application/zip') {
  const curl = spawnSync('curl.exe', ['--version'], { encoding: 'utf8' });
  if (curl.status === 0) {
    console.log('      uploading with curl.exe (no 5 minute header timeout)');
    return uploadWithCurl(token, uploadUrl, assetName, file, contentType);
  }
  return api(
    token,
    'POST',
    `${uploadUrl}?name=${encodeURIComponent(assetName)}`,
    bytes,
    contentType,
  );
}

/**
 * The update manifest.
 *
 * The app looks at ONE fixed URL (releases/latest/download/update.json), so
 * the asset name must never change. It tells the app which version is new,
 * where to get it and how to prove that the download is intact.
 */
const MANIFEST_NAME = 'update.json';

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Markdown -> plain text (the native dialog shows no markdown). */
function toPlainText(markdown) {
  return markdown
    .split('\n')
    .map((line) =>
      line
        .replace(/^#+\s*/, '')
        .replace(/\*\*/g, '')
        .replace(/`/g, '')
        .replace(/^\s*[-*]\s*/, '· '),
    )
    .filter((line) => line.trim())
    .join('\n');
}

function buildManifest({ version, owner, repo, assetName, sha256, size, notes }) {
  return {
    version,
    url: `https://github.com/${owner}/${repo}/releases/download/v${version}/${assetName}`,
    sha256,
    size,
    notes: toPlainText(notes),
    publishedAt: new Date().toISOString(),
  };
}

async function main() {
  ensureNetworkAccess();

  const version = readVersion();
  const { owner, repo } = parseRemote();
  console.log(`repository: ${owner}/${repo}`);
  console.log(`version:    ${version}`);

  // The manifest only mode does not build a new zip: the package on the
  // server stays as it is and only update.json is refreshed.
  const zip = MANIFEST_ONLY ? null : makeZip(version);

  if (DRY_RUN) {
    console.log('[2/3] dry run - not talking to GitHub');
    console.log('[3/3] dry run - nothing uploaded');
    console.log(`OK: ${zip}`);
    return 0;
  }

  const token = getToken(owner);
  const tag = readTag(version);
  console.log(`[2/3] creating the release for ${tag}`);

  const notes = buildNotes(version);
  let release = null;
  try {
    release = await api(token, 'GET', `https://api.github.com/repos/${owner}/${repo}/releases/tags/${tag}`);
    console.log(`      the release for ${tag} already exists - reusing it`);
  } catch (err) {
    if (err.status !== 404) throw err;
    release = await api(
      token,
      'POST',
      `https://api.github.com/repos/${owner}/${repo}/releases`,
      JSON.stringify({
        tag_name: tag,
        name: `${APP_NAME} v${version}`,
        body: notes,
        draft: false,
        prerelease: false,
      }),
      'application/json',
    );
    console.log(`      created release #${release.id}`);
  }

  // Replace an asset of the same name if it is already there.
  const assetName = MANIFEST_ONLY
    ? `BatchOfUpgrade-v${version}-win-x64.zip`
    : path.basename(zip);
  const uploadUrl = String(release.upload_url || '').replace(/\{.*$/, '');
  if (!uploadUrl) throw new Error('the release has no upload_url');

  // The manifest describes the package on the server. In the manifest only
  // mode that package is not rebuilt here - its digest is read from the
  // server instead, so the manifest really describes what is downloadable.
  let packageSha256;
  let packageSize;
  let uploaded = null;
  if (MANIFEST_ONLY) {
    const asset = (release.assets || []).find((a) => a.name === assetName);
    if (!asset) throw new Error(`the release has no asset ${assetName}`);
    const digest = String(asset.digest || '');
    if (!digest.startsWith('sha256:')) {
      throw new Error(`the server does not report a sha256 digest for ${assetName}`);
    }
    packageSha256 = digest.slice('sha256:'.length);
    packageSize = asset.size;
    console.log(`      keeping the package on the server (${packageSize} bytes, ${packageSha256})`);
  } else {
    const existing = (release.assets || []).find((a) => a.name === assetName);
    if (existing) {
      console.log(`      replacing the old asset ${assetName}`);
      await api(
        token,
        'DELETE',
        `https://api.github.com/repos/${owner}/${repo}/releases/assets/${existing.id}`,
      );
    }

    console.log(`[3/3] uploading ${assetName}`);
    const bytes = fs.readFileSync(zip);
    uploaded = await uploadAsset(token, uploadUrl, assetName, zip, bytes);
    packageSha256 = sha256(zip);
    packageSize = fs.statSync(zip).size;
  }

  // The update manifest - the app reads it from a FIXED url, so the asset
  // name must always stay "update.json".
  const manifest = buildManifest({
    version,
    owner,
    repo,
    assetName,
    sha256: packageSha256,
    size: packageSize,
    notes,
  });
  const manifestPath = path.join(TMP_DIR, MANIFEST_NAME);
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`      manifest: ${manifestPath}`);

  const oldManifest = (release.assets || []).find((a) => a.name === MANIFEST_NAME);
  if (oldManifest) {
    console.log(`      replacing the old manifest ${MANIFEST_NAME}`);
    await api(
      token,
      'DELETE',
      `https://api.github.com/repos/${owner}/${repo}/releases/assets/${oldManifest.id}`,
    );
  }
  const uploadedManifest = await uploadAsset(
    token,
    uploadUrl,
    MANIFEST_NAME,
    manifestPath,
    fs.readFileSync(manifestPath),
    'application/json',
  );

  if (uploaded) {
    console.log(`OK: ${uploaded.browser_download_url}`);
    console.log(`    asset:   ${uploaded.name} (${(uploaded.size / (1024 * 1024)).toFixed(1)} MB)`);
  } else {
    console.log(`OK: the package on the server stays as it is`);
  }
  console.log(`    release: ${release.html_url}`);
  console.log(`    manifest: ${uploadedManifest.browser_download_url}`);
  return 0;
}

process.exit(await main());
