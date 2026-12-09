#!/usr/bin/env node
/**
 * Write the product version into the Windows version resource of an exe.
 *
 * Without this the green build identifies itself as Electron:
 *   ProductName = "Electron", CompanyName = "GitHub, Inc.",
 *   FileVersion = 44.4.5, OriginalFilename = "electron.exe"
 * i.e. Explorer's property dialog claims our product is somebody else's.
 *
 * The version comes from app/package.json - the single source of truth. The
 * packaging script writes it in automatically, so bumping the version there
 * is enough.
 *
 * resedit is pure JavaScript - no native binary, no download.
 *
 * Usage: node scripts/set-exe-version.mjs <exePath>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ResEdit from 'resedit';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_JSON = path.join(APP_DIR, 'package.json');

/**
 * Languages the version resource carries.
 *
 * zh-CN first (the product is Chinese), en-US as the fallback so the property
 * dialog is not empty on an English Windows.
 */
const LANGUAGES = [
  { lang: 2052, codepage: 1200 }, // zh-CN
  { lang: 1033, codepage: 1200 }, // en-US
];

/**
 * Split "1.2.3" into the four 16 bit parts of a Windows version.
 * Anything missing stays 0.
 */
function versionParts(version) {
  const parts = String(version || '0')
    .split(/[.+-]/)
    .map((p) => Number.parseInt(p, 10))
    .map((n) => (Number.isFinite(n) && n >= 0 && n <= 65535 ? n : 0));
  while (parts.length < 4) parts.push(0);
  return parts.slice(0, 4);
}

/**
 * Stamp the version resource of an executable in place.
 *
 * @param {string} exePath
 * @param {{version: string, productName: string, description: string,
 *          company: string, originalFilename: string, copyright: string}} meta
 * @returns {{fileVersion: string, productVersion: string, strings: object}}
 */
export function setExeVersion(exePath, meta) {
  const data = fs.readFileSync(exePath);
  const exe = ResEdit.NtExecutable.from(data, { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(exe);

  const list = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  if (list.length === 0) {
    throw new Error('the executable has no version resource');
  }
  const vi = list[0];

  const [major, minor, patch, build] = versionParts(meta.version);

  // The strings Windows shows in the property dialog.
  const strings = {
    CompanyName: meta.company,
    FileDescription: meta.description,
    FileVersion: meta.version,
    InternalName: meta.productName,
    LegalCopyright: meta.copyright,
    OriginalFilename: meta.originalFilename,
    ProductName: meta.productName,
    ProductVersion: meta.version,
  };

  vi.replaceAvailableLanguages(LANGUAGES);
  for (const language of LANGUAGES) {
    vi.setStringValues(language, strings, true);
    vi.setFileVersion(major, minor, patch, build, language.lang);
    vi.setProductVersion(major, minor, patch, build, language.lang);
  }
  // SquirrelAwareVersion belongs to the Squirrel installer - we do not use it.
  for (const language of LANGUAGES) {
    vi.removeStringValue(language, 'SquirrelAwareVersion');
  }
  vi.outputToResourceEntries(res.entries);

  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));

  return { fileVersion: meta.version, productVersion: meta.version, strings };
}

/**
 * The metadata written into the executable - taken from package.json so that
 * the version only ever has to be changed in one place.
 */
export function readExeMeta() {
  const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON, 'utf8'));
  const productName = pkg.productName || pkg.name || 'BatchOfUpgrade';
  return {
    version: pkg.version || '0.0.0',
    productName,
    description: '软件升级脚本生成器（扫描 winget / npm / pip 可升级项并生成升级批处理）',
    company: pkg.author && pkg.author !== productName ? pkg.author : 'upquark',
    originalFilename: `${productName}.exe`,
    copyright: 'Copyright (c) 2026 upquark',
  };
}

// Only act as a CLI when this file is the entry point.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const exe = process.argv[2] ? path.resolve(process.argv[2]) : '';
  if (!exe || !fs.existsSync(exe)) {
    console.error('usage: node scripts/set-exe-version.mjs <exePath>');
    process.exit(2);
  }
  const meta = readExeMeta();
  const result = setExeVersion(exe, meta);
  console.log(`OK: ${path.basename(exe)} version ${result.fileVersion} (${meta.productName})`);
}
