// Read the version resource of an executable (diagnostic).
const fs = require('node:fs');
const R = require('resedit');

const exePath = process.argv[2];
const exe = R.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
const res = R.NtExecutableResource.from(exe);
const list = R.Resource.VersionInfo.fromEntries(res.entries);
console.log('version info blocks:', list.length);
for (const vi of list) {
  const f = vi.fixedInfo;
  console.log('  lang:', vi.lang);
  console.log(
    '  fileVersion:    ',
    `${f.fileVersionMS >> 16}.${f.fileVersionMS & 0xffff}.${f.fileVersionLS >> 16}.${f.fileVersionLS & 0xffff}`,
  );
  console.log(
    '  productVersion: ',
    `${f.productVersionMS >> 16}.${f.productVersionMS & 0xffff}.${f.productVersionLS >> 16}.${f.productVersionLS & 0xffff}`,
  );
  console.log('  available languages:', JSON.stringify(vi.getAvailableLanguages()));
  for (const lang of vi.getAvailableLanguages()) {
    const values = vi.getStringValues(lang);
    for (const key of Object.keys(values)) {
      console.log(`    [${lang.lang}/${lang.codepage}] ${key} = ${JSON.stringify(values[key])}`);
    }
  }
}
