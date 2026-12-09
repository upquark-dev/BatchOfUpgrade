// Read back the icon resources of an executable (diagnostic helper).
const fs = require('node:fs');
const R = require('resedit');

const exePath = process.argv[2];
const exe = R.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
const res = R.NtExecutableResource.from(exe);
const groups = R.Resource.IconGroupEntry.fromEntries(res.entries);
console.log('icon groups:', groups.map((g) => ({ id: g.id, lang: g.lang, sizes: g.icons.map((i) => i.width || 256) })));
for (const g of groups) {
  // getIconItemsFromEntries returns IconItem / RawIconItem instances.
  const items = g.getIconItemsFromEntries(res.entries);
  console.log(
    `group #${g.id} lang=${g.lang} items=`,
    items.map((i) => ({
      w: i.width || 256,
      h: i.height || 256,
      kind: i.isIcon() ? 'DIB' : 'PNG',
      bytes: i.generate ? i.generate().byteLength : i.bin.byteLength,
    })),
  );
}
