/**
 * Rasterize an SVG file into PNGs of several sizes.
 *
 * Runs as the Electron main process (Electron cannot be required from plain
 * node). The SVG is drawn on a canvas inside one page load, so every size
 * comes from a single window - creating a window per size is flaky on this
 * machine (the second loadFile fails with ERR_FAILED).
 *
 * Usage: electron rasterize.cjs <svg> <outDir> <size,size,...>
 */
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const args = process.argv.slice(2);
const SVG = path.resolve(args[0]);
const OUT_DIR = path.resolve(args[1]);
const SIZES = args[2].split(',').map(Number);

app.disableHardwareAcceleration();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  try {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    // Keep Chromium's cache inside the project (app/out/icons) - the default
    // userData dir belongs to the installed app and may be locked.
    app.setPath('userData', path.join(OUT_DIR, '_userdata'));

    const svg = fs.readFileSync(SVG, 'utf8');
    const base = path.basename(SVG, '.svg');
    const html = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<script>
const SIZES = ${JSON.stringify(SIZES)};
const SVG = ${JSON.stringify(svg)};
async function drawAll() {
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(SVG);
  await img.decode();
  const out = {};
  for (const size of SIZES) {
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(img, 0, 0, size, size);
    out[size] = c.toDataURL('image/png');
  }
  return out;
}
window.renderAll = drawAll;
</script></body></html>`;

    const tmpHtml = path.join(OUT_DIR, `_r_${base}.html`);
    fs.writeFileSync(tmpHtml, html, 'utf8');

    const win = new BrowserWindow({
      width: 512,
      height: 512,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      webPreferences: { offscreen: true },
    });
    await win.loadFile(tmpHtml);
    await sleep(300);
    const result = await win.webContents.executeJavaScript('window.renderAll()');
    for (const size of SIZES) {
      const buf = Buffer.from(result[size].split(',')[1], 'base64');
      const out = path.join(OUT_DIR, `icon-${size}.png`);
      fs.writeFileSync(out, buf);
      console.log(`  ${path.basename(out)} ${buf.length} bytes`);
    }
    fs.unlinkSync(tmpHtml);
    win.destroy();
  } catch (err) {
    console.error('FAIL', err && err.stack ? err.stack : String(err));
    app.exit(1);
  }
  app.exit(0);
});
