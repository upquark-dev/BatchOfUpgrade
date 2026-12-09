#!/usr/bin/env node
/**
 * Build the application icon from its vector source.
 *
 *   app/assets/icon.svg  ->  app/assets/icon-<size>.png  (16..256)
 *                         ->  app/assets/icon.ico        (multi size)
 *                         ->  app/assets/icon.png        (256, window icon)
 *
 * Two steps, both offline:
 *   1. rasterize: the SVG is drawn on a canvas inside the Chromium that ships
 *      with Electron (no image library, no network, no native binary).
 *   2. pack: the PNGs are assembled into a classic .ico with BMP/DIB entries.
 *
 * The rasterizer runs as a separate Electron process (scripts/rasterize.cjs):
 * Electron cannot be required from a plain node process.
 *
 * Usage: node scripts/build-icons.mjs
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pngToIco from 'png-to-ico';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS_DIR = path.join(APP_DIR, 'assets');
const SOURCE_SVG = path.join(ASSETS_DIR, 'icon.svg');
const RASTERIZE = path.join(APP_DIR, 'scripts', 'rasterize.cjs');

/**
 * Icon sizes.
 *
 * 16/24/32/48 are what Windows uses for the task bar, the title bar, the
 * Alt-Tab list and small Explorer views; 64/128/256 cover the large views and
 * Explorer's "large icons" mode.
 */
const SIZES = [16, 24, 32, 48, 64, 128, 256];

function fail(message) {
  console.error(`ABORT: ${message}`);
  process.exit(1);
}

/**
 * Run the rasterizer (an Electron process) and return the rendered PNG paths.
 */
function rasterize() {
  const electronExe = path.join(APP_DIR, 'node_modules', 'electron', 'dist', 'electron.exe');
  if (!fs.existsSync(electronExe)) {
    fail('Electron runtime missing in app/node_modules/electron/dist - run "npm install" first.');
  }

  const outDir = path.join(APP_DIR, 'out', 'icons');
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  // The host injects ELECTRON_RUN_AS_NODE=1, which turns the Electron binary
  // into a plain node process and makes it exit immediately. The key must be
  // removed entirely - an empty value still counts as "set".
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  const res = spawnSync(electronExe, [RASTERIZE, SOURCE_SVG, outDir, SIZES.join(',')], {
    cwd: APP_DIR,
    stdio: 'inherit',
    env,
  });
  if (res.status !== 0) {
    fail(`rasterizer failed (exit ${res.status})`);
  }

  const out = [];
  for (const size of SIZES) {
    const png = path.join(outDir, `icon-${size}.png`);
    if (!fs.existsSync(png)) {
      fail(`rasterizer did not produce ${path.basename(png)}`);
    }
    out.push({ size, png });
  }
  return out;
}

async function main() {
  if (!fs.existsSync(SOURCE_SVG)) {
    fail(`icon source missing: ${SOURCE_SVG}`);
  }

  console.log(`[1/2] rasterizing ${path.basename(SOURCE_SVG)}`);
  const rendered = rasterize();

  console.log(`[2/2] packing ${rendered.length} sizes into icon.ico`);
  // An array of PNG files is packed as-is (no resizing).
  const ico = await pngToIco(rendered.map((r) => r.png));
  fs.writeFileSync(path.join(ASSETS_DIR, 'icon.ico'), ico);

  // Copy every size into assets/ so the packaged app can ship them.
  for (const { size, png } of rendered) {
    fs.copyFileSync(png, path.join(ASSETS_DIR, `icon-${size}.png`));
  }
  // The 256px PNG doubles as the window / task bar icon.
  fs.copyFileSync(path.join(ASSETS_DIR, 'icon-256.png'), path.join(ASSETS_DIR, 'icon.png'));

  console.log(`OK: ${path.join(ASSETS_DIR, 'icon.ico')} (${ico.length} bytes)`);
  console.log(`OK: ${path.join(ASSETS_DIR, 'icon.png')}`);
  return 0;
}

process.exit(await main());
