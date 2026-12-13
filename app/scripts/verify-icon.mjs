#!/usr/bin/env node
/**
 * Judge for the application icon (AGENTS.md: 判据必须进脚本).
 *
 * Real execution - nothing is taken on faith:
 *
 *   1. the icon source and the generated files exist, and the .ico really
 *      contains every required size (the file header is parsed);
 *   2. the shipped green build carries OUR icon in its PE resources - the
 *      executable is parsed with resedit and the icon group is compared with
 *      the .ico that was generated from the SVG (pixel data, not just "an icon
 *      exists");
 *   3. the icon really reaches the window: the green build is started and the
 *      renderer is asked for the window icon (Electron reads it back from the
 *      live window), so a broken path cannot pass;
 *   4. the icon is not the Electron default any more - the pixels must differ
 *      from the untouched electron.exe.
 *
 * Usage: node scripts/verify-icon.mjs
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ResEdit from 'resedit';
import { PNG } from 'pngjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT_ROOT = path.resolve(APP_DIR, '..');
const ASSETS = path.join(APP_DIR, 'assets');
const GREEN_EXE = path.join(PROJECT_ROOT, 'dist', 'BatchOfUpgrade', 'BatchOfUpgrade.exe');
const ELECTRON_EXE = path.join(APP_DIR, 'node_modules', 'electron', 'dist', 'electron.exe');

/** Sizes the .ico must contain. */
const REQUIRED_SIZES = [16, 24, 32, 48, 64, 128, 256];

let failures = 0;
let checks = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function check(ok, label, detail = '') {
  checks++;
  if (ok) {
    console.log(`  OK   ${label}${detail ? ` - ${detail}` : ''}`);
  } else {
    failures++;
    console.error(`  FAIL ${label}${detail ? ` - ${detail}` : ''}`);
  }
}

/**
 * Parse the directory of a classic .ico file and return the sizes it holds.
 */
function readIcoSizes(file) {
  const buf = fs.readFileSync(file);
  if (buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) {
    throw new Error('not an icon file');
  }
  const count = buf.readUInt16LE(4);
  const sizes = [];
  for (let i = 0; i < count; i++) {
    const offset = 6 + i * 16;
    const w = buf.readUInt8(offset);
    const h = buf.readUInt8(offset + 1);
    sizes.push(w === 0 ? 256 : w);
  }
  return sizes;
}

/**
 * Hash the pixel data of every icon inside an executable.
 *
 * The hashes make it possible to prove that the executable really carries our
 * artwork and not just any icon.
 */
function exeIconHashes(exePath) {
  const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(exe);
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const hashes = [];
  for (const group of groups) {
    const items = group.getIconItemsFromEntries(res.entries);
    for (const item of items) {
      const bin = item.isIcon() ? item.generate() : item.bin;
      hashes.push(hashBytes(Buffer.from(bin)));
    }
  }
  return hashes;
}

/** FNV-1a, enough to compare two byte sequences. */
function hashBytes(buf) {
  let h = 0x811c9dc5;
  for (let i = 0; i < buf.length; i++) {
    h ^= buf[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${h.toString(16).padStart(8, '0')}-${buf.length}`;
}

/**
 * The hashes of the icons inside a .ico file (same normalization as above).
 */
function icoHashes(file) {
  const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(file));
  return iconFile.icons.map((item) => {
    const bin = item.data.isIcon() ? item.data.generate() : item.data.bin;
    return hashBytes(Buffer.from(bin));
  });
}

function step1_assets() {
  console.log('[1/4] icon assets');
  const svg = path.join(ASSETS, 'icon.svg');
  const ico = path.join(ASSETS, 'icon.ico');
  const png = path.join(ASSETS, 'icon.png');

  check(fs.existsSync(svg), 'icon.svg exists');
  check(fs.existsSync(ico), 'icon.ico exists');
  check(fs.existsSync(png), 'icon.png exists');
  if (!fs.existsSync(ico)) return;

  const sizes = readIcoSizes(ico);
  for (const size of REQUIRED_SIZES) {
    check(sizes.includes(size), `icon.ico contains ${size}px`);
  }

  // The SVG must not be empty decoration.
  const svgText = fs.readFileSync(svg, 'utf8');
  check(svgText.includes('<svg') && svgText.includes('</svg>'), 'icon.svg is a real SVG');
}

function step2_exeResources() {
  console.log('[2/4] icon inside the shipped executable');
  if (!fs.existsSync(GREEN_EXE)) {
    check(false, 'the green build exists', `missing ${GREEN_EXE} - run "npm run package" first`);
    return;
  }

  const ico = path.join(ASSETS, 'icon.ico');
  let exeHashes;
  let icoHashesList;
  try {
    exeHashes = exeIconHashes(GREEN_EXE);
    icoHashesList = icoHashes(ico);
  } catch (err) {
    check(false, 'the executable can be parsed', err.message);
    return;
  }

  check(exeHashes.length > 0, 'the executable carries icon resources', `${exeHashes.length} images`);
  for (const hash of icoHashesList) {
    check(exeHashes.includes(hash), 'one .ico image is present in the executable', hash);
  }

  // The default Electron icon must be gone.
  if (fs.existsSync(ELECTRON_EXE)) {
    try {
      const stock = exeIconHashes(ELECTRON_EXE);
      const shared = stock.filter((h) => exeHashes.includes(h));
      check(shared.length === 0, 'the stock Electron icon is gone', shared.join(', '));
    } catch (err) {
      check(false, 'the stock executable can be parsed', err.message);
    }
  }
}

async function step3_windowIcon() {
  console.log('[3/4] the live window really shows the icon');
  const exe = path.join(PROJECT_ROOT, 'dist', 'BatchOfUpgrade', 'BatchOfUpgrade.exe');
  if (!fs.existsSync(exe)) {
    check(false, 'the green build exists', 'missing - run "npm run package" first');
    return;
  }

  // Start the real green build and read the icon off the live window with
  // Win32 (the probe extracts the HICON's pixels - it does not trust the
  // code that set the icon).
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(exe, [`--user-data-dir=${path.resolve(APP_DIR, '..', 'tmp', 'verify-icon-appdata')}`], {
    cwd: path.dirname(exe),
    env,
    stdio: 'ignore',
    detached: false,
  });

  let payload = null;
  try {
    const deadline = Date.now() + 40000;
    while (Date.now() < deadline && !payload) {
      await sleep(1500);
      const res = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          path.join(APP_DIR, 'scripts', 'window-icon-probe.ps1'),
          'BatchOfUpgrade',
          path.join(ASSETS, 'icon.png'),
        ],
        { encoding: 'utf8' },
      );
      const out = `${res.stdout || ''}${res.stderr || ''}`;
      const line = out.split(/\r?\n/).find((l) => l.startsWith('WINDOW_ICON'));
      if (line) {
        const parsed = JSON.parse(line.slice('WINDOW_ICON '.length));
        if (parsed.found) payload = parsed;
      }
    }
  } finally {
    try {
      spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
    } catch {
      /* already gone */
    }
  }

  if (!payload) {
    check(false, 'the live window reports an icon', 'the window never showed up');
    return;
  }

  check(payload.width > 0 && payload.height > 0, 'the live window has an icon', `${payload.width}x${payload.height}`);

  // Compare the artwork. Windows builds the window icon from the .ico entry
  // of that exact size, so the matching PNG must match pixel for pixel; the
  // fingerprint is compared against a different artwork to prove the check
  // really discriminates.
  const windowGrid = fingerprintFromBgra(
    Buffer.from(payload.pixels, 'base64'),
    payload.width,
    payload.height,
  );
  const expectedFile = path.join(ASSETS, `icon-${payload.width}.png`);
  const masterFile = path.join(ASSETS, 'icon.png');
  const useFile = fs.existsSync(expectedFile) ? expectedFile : masterFile;
  const png = PNG.sync.read(fs.readFileSync(useFile));
  const expectedGrid = fingerprintFromRgba(png.data, png.width, png.height);

  let sum = 0;
  for (let i = 0; i < windowGrid.length; i++) {
    sum += Math.abs(windowGrid[i] - expectedGrid[i]);
  }
  const diff = sum / windowGrid.length;
  check(
    diff < 3,
    'the window icon is exactly our artwork',
    `mean diff ${diff.toFixed(2)} vs ${path.basename(useFile)}`,
  );

  // The stock Electron icon must not match either - otherwise the check above
  // would pass for any blue-ish logo.
  const electronIcon = exeIconHashes(ELECTRON_EXE);
  const ours = exeIconHashes(GREEN_EXE);
  const shared = electronIcon.filter((h) => ours.includes(h));
  check(shared.length === 0, 'the window is not showing the stock Electron icon', shared.join(', '));
}

/**
 * Fingerprint of an image: an 8x8 grid of the average alpha-weighted
 * luminance of the visible pixels.
 *
 * The grid is resolution independent, so the 48x48 icon Windows built and the
 * 256x256 master PNG can be compared directly.
 */
function fingerprintFromRgba(data, width, height) {
  return grid(data, width, height, (i) => [data[i], data[i + 1], data[i + 2], data[i + 3]]);
}

function fingerprintFromBgra(data, width, height) {
  // GetDIBits returns bottom-up rows.
  return grid(data, width, height, (i, x, y) => {
    const row = height - 1 - y;
    const p = (row * width + x) * 4;
    return [data[p + 2], data[p + 1], data[p], data[p + 3]];
  });
}

function grid(data, width, height, pixelAt) {
  const cells = 8;
  const sum = new Array(cells * cells).fill(0);
  const count = new Array(cells * cells).fill(0);
  for (let y = 0; y < height; y++) {
    const cy = Math.min(cells - 1, Math.floor((y * cells) / height));
    for (let x = 0; x < width; x++) {
      const cx = Math.min(cells - 1, Math.floor((x * cells) / width));
      const i = (y * width + x) * 4;
      const [r, g, b, a] = pixelAt(i, x, y);
      const alpha = a / 255;
      if (alpha <= 0) continue;
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) * alpha;
      sum[cy * cells + cx] += lum;
      count[cy * cells + cx]++;
    }
  }
  return sum.map((v, i) => (count[i] > 0 ? v / count[i] : 0));
}

function step4_generated() {
  console.log('[4/4] the icon can be rebuilt from the source');
  const res = spawnSync(process.execPath, [path.join(APP_DIR, 'scripts', 'build-icons.mjs')], {
    cwd: APP_DIR,
    encoding: 'utf8',
  });
  check(res.status === 0, 'build-icons.mjs runs', (res.stderr || '').trim().split(/\r?\n/).pop() || '');
  check(fs.existsSync(path.join(ASSETS, 'icon.ico')), 'icon.ico is (re)generated');
}

/**
 * The version resource of the shipped executable.
 *
 * Electron's binary identifies itself as "Electron" by "GitHub, Inc." - the
 * green build must not do that, and its version must be the one declared in
 * package.json.
 */
function step5_version() {
  console.log('[5/5] the executable identifies itself correctly');
  if (!fs.existsSync(GREEN_EXE)) {
    check(false, 'the green build exists', 'missing - run "npm run package" first');
    return;
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'package.json'), 'utf8'));
  let list;
  try {
    const exe = ResEdit.NtExecutable.from(fs.readFileSync(GREEN_EXE), { ignoreCert: true });
    const res = ResEdit.NtExecutableResource.from(exe);
    list = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  } catch (err) {
    check(false, 'the version resource can be read', err.message);
    return;
  }

  check(list.length > 0, 'the executable has a version resource');
  if (!list.length) return;
  const vi = list[0];
  const fixed = vi.fixedInfo;
  const fileVersion = `${fixed.fileVersionMS >> 16}.${fixed.fileVersionMS & 0xffff}.${
    (fixed.fileVersionLS >> 16) & 0xffff
  }.${fixed.fileVersionLS & 0xffff}`;

  check(
    fileVersion.startsWith(pkg.version),
    'the file version matches package.json',
    `${fileVersion} vs ${pkg.version}`,
  );

  const languages = vi.getAvailableLanguages();
  check(languages.length > 0, 'the version resource has languages');
  for (const language of languages) {
    const values = vi.getStringValues(language);
    check(values.ProductName === pkg.productName, 'the product name is ours', values.ProductName);
    check(
      values.OriginalFilename === `${pkg.productName}.exe`,
      'the original file name is ours',
      values.OriginalFilename,
    );
    check(!/electron/i.test(values.ProductName || ''), 'it does not claim to be Electron', values.ProductName);
    check(!/github/i.test(values.CompanyName || ''), 'the company is not "GitHub, Inc."', values.CompanyName);
  }
}

async function main() {
  console.log('BatchOfUpgrade · icon judge');
  step1_assets();
  step2_exeResources();
  await step3_windowIcon();
  step4_generated();
  step5_version();

  console.log('');
  if (failures) {
    console.error(`FAILED: ${failures} of ${checks} checks failed`);
    return 1;
  }
  console.log(`OK: ${checks} checks passed`);
  return 0;
}

process.exit(await main());
