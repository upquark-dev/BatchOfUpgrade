// Diagnostic: how well does the window-icon fingerprint discriminate?
const fs = require('node:fs');
const path = require('node:path');
const { PNG } = require('pngjs');
const { spawnSync } = require('node:child_process');

const ASSETS = path.resolve(__dirname, '..', 'assets');
const ROOT = path.resolve(__dirname, '..', '..');

/** 8x8 grid of the average alpha-weighted luminance. */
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

const probe = spawnSync(
  'powershell.exe',
  [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    path.join(__dirname, 'window-icon-probe.ps1'),
    'BatchOfUpgrade',
    path.join(ASSETS, 'icon.png'),
  ],
  { encoding: 'utf8' },
);
const line = (probe.stdout || '').split(/\r?\n/).find((l) => l.startsWith('WINDOW_ICON'));
if (!line) {
  console.log('no window');
  process.exit(1);
}
const payload = JSON.parse(line.slice('WINDOW_ICON '.length));
const raw = Buffer.from(payload.pixels, 'base64');
const winGrid = grid(raw, payload.width, payload.height, (i, x, y) => {
  const row = payload.height - 1 - y; // GetDIBits is bottom-up
  const p = (row * payload.width + x) * 4;
  return [raw[p + 2], raw[p + 1], raw[p], raw[p + 3]];
});

function diffAgainst(file) {
  const png = PNG.sync.read(fs.readFileSync(file));
  const g = grid(png.data, png.width, png.height, (i) => [
    png.data[i],
    png.data[i + 1],
    png.data[i + 2],
    png.data[i + 3],
  ]);
  let sum = 0;
  for (let i = 0; i < winGrid.length; i++) sum += Math.abs(winGrid[i] - g[i]);
  return (sum / winGrid.length).toFixed(2);
}

for (const file of ['icon.png', 'icon-48.png', 'icon-32.png', 'icon-256.png']) {
  console.log(`window vs ${file}: ${diffAgainst(path.join(ASSETS, file))}`);
}
// A different artwork must be far away.
const other = path.join(ROOT, 'tmp', 'icons', 'out', 'candidate-b-256.png');
if (fs.existsSync(other)) {
  console.log(`window vs candidate-b (different art): ${diffAgainst(other)}`);
}
console.log('window grid:', winGrid.map((v) => v.toFixed(0)).join(','));
