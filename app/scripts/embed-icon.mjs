#!/usr/bin/env node
/**
 * Write the application icon into a Windows executable.
 *
 * The green build renames electron.exe to BatchOfUpgrade.exe; the icon still
 * lives in the PE resource section at that point, so Explorer's icon cache
 * would keep showing the Electron logo. This script replaces the icon
 * resources (RT_GROUP_ICON + RT_ICON) with our own .ico.
 *
 * resedit is pure JavaScript - no native binary, no download (rcedit and
 * electron-builder both need GitHub for their tools, which is unreliable on
 * this network).
 *
 * Usage: node scripts/embed-icon.mjs <exePath> <icoPath>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ResEdit from 'resedit';

const args = process.argv.slice(2);
const EXE = args[0] ? path.resolve(args[0]) : '';
const ICO = args[1] ? path.resolve(args[1]) : '';

/**
 * Replace the icon resources of an executable in place.
 *
 * @param {string} exePath
 * @param {string} icoPath
 * @returns {{groupIds: number[], replaced: number}} what was changed
 */
export function embedIcon(exePath, icoPath) {
  const data = fs.readFileSync(exePath);
  // Electron's binaries are Authenticode signed; the signature covers the
  // whole file, so it must be ignored while parsing (and it is invalidated
  // by the rewrite - see the note in AGENTS.md).
  const exe = ResEdit.NtExecutable.from(data, { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(exe);

  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  if (groups.length === 0) {
    throw new Error('no icon group found in the executable');
  }

  const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));
  if (iconFile.icons.length === 0) {
    throw new Error(`no images in ${path.basename(icoPath)}`);
  }

  // Replace every icon group the executable has, so Explorer does not keep
  // showing a cached group of the old logo.
  for (const group of groups) {
    ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
      res.entries,
      group.id,
      group.lang,
      iconFile.icons.map((item) => item.data),
    );
  }

  res.outputResource(exe);
  const out = Buffer.from(exe.generate());
  fs.writeFileSync(exePath, out);

  return { groupIds: groups.map((g) => g.id), replaced: iconFile.icons.length };
}

// Only act as a CLI when this file is the entry point - the packaging script
// imports embedIcon() from here.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!EXE || !ICO) {
    console.error('usage: node scripts/embed-icon.mjs <exePath> <icoPath>');
    process.exit(2);
  }
  if (!fs.existsSync(EXE)) {
    console.error(`ABORT: executable not found: ${EXE}`);
    process.exit(1);
  }
  if (!fs.existsSync(ICO)) {
    console.error(`ABORT: icon not found: ${ICO}`);
    process.exit(1);
  }
  const result = embedIcon(EXE, ICO);
  console.log(
    `OK: icon embedded into ${path.basename(EXE)} ` +
      `(${result.replaced} sizes, icon group #${result.groupIds.join(', #')})`,
  );
}
