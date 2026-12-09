// Check whether a PE file carries an Authenticode certificate.
const fs = require('node:fs');
const R = require('resedit');

const exePath = process.argv[2];
const data = fs.readFileSync(exePath);
try {
  R.NtExecutable.from(data);
  console.log(`${exePath}: NOT signed (parsed without ignoreCert)`);
} catch (err) {
  console.log(`${exePath}: SIGNED - ${err.message}`);
}
