// Check whether Electron can load our .ico / .png as a NativeImage.
const path = require('node:path');
const { app, nativeImage } = require('electron');

app.whenReady().then(() => {
  for (const file of ['icon.ico', 'icon.png', 'icon-256.png']) {
    const p = path.resolve(__dirname, '..', 'assets', file);
    const img = nativeImage.createFromPath(p);
    console.log(
      `${file}: empty=${img.isEmpty()} size=${JSON.stringify(img.getSize())}`,
    );
  }
  app.exit(0);
});
