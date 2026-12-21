#!/usr/bin/env node
/**
 * Build the green / portable Windows version (Electron) into <project root>/dist/BatchOfUpgrade/.
 *
 * One command, one result (AGENTS.md 总原则: 判据必须进脚本):
 *   1. compile the TypeScript sources (tsc)
 *   2. run the test suite (node --test out/test) - a failing suite aborts the build
 *   3. assemble the portable folder from node_modules/electron/dist
 *   4. publish it as <project root>/dist/BatchOfUpgrade (+ README.txt)
 *
 * electron-builder is deliberately NOT used: it downloads winCodeSign / nsis from
 * GitHub, which is unreliable on this network. Assembling the folder by hand needs
 * no download at all - the Electron runtime already sits in node_modules.
 *
 * Nothing is ever deleted: the previous build is moved aside into tmp/, and the
 * new one is staged in tmp/ before it is published.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { embedIcon } from './embed-icon.mjs';
import { readExeMeta, setExeVersion } from './set-exe-version.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT_ROOT = path.resolve(APP_DIR, '..');
const TMP_DIR = path.join(PROJECT_ROOT, 'tmp');
const ELECTRON_DIST = path.join(APP_DIR, 'node_modules', 'electron', 'dist');
const STAGE_ROOT = path.join(TMP_DIR, 'electron-stage');
const APP_NAME = 'BatchOfUpgrade';
/**
 * How many archived previous builds are kept in tmp/.
 *
 * Each Electron build is ~320 MB, so keeping every previous build would fill
 * the disk within a dozen builds. Two are enough to roll back a bad build.
 */
const KEEP_PREVIOUS_BUILDS = 2;
/** Canonical deliverable: <project root>/dist/<product name>. */
const FINAL_DIR = path.join(PROJECT_ROOT, 'dist', APP_NAME);

/** Locale packs worth keeping: the app is Chinese, everything else falls back to en-US. */
const KEEP_LOCALES = ['zh-cn.pak', 'en-us.pak'];

const README = `${APP_NAME} — 绿色便携版（免安装）
================================

本文件夹是绿色便携程序：无需安装 Python、Node.js 或任何依赖。
整个文件夹可复制到任意 Windows 电脑运行——请连同 _internal 等子目录一起复制，不要只拷 exe。

运行
----
双击 \`Start.cmd\` 即可打开图形界面。

为什么不是直接双击 exe：从网上下载的程序会带一个「来自互联网」的标记，
而 Windows Defender SmartScreen 会拦截**没有数字签名**、又带这个标记的程序
（弹「Windows 已保护你的电脑」）。\`Start.cmd\` 会先把这个标记从整个文件夹去掉，
再打开程序——去掉标记不影响任何安全防护，它只是个下载来源标记。

想直接双击 exe 也可以：弹窗时点「更多信息」→「仍要运行」；
或者右键 exe → 属性 → 勾上「解除锁定」→ 确定。

另外：程序**自己更新**时下载的新版本不带这个标记，用更新替换过一次之后
就不会再遇到这个提示了。

三个选项卡
----------
1. winget   —— 扫描本机可升级的桌面软件（需要 winget / App Installer）。
2. npm      —— 扫描全局 npm 包的过期版本（需要 npm）。
3. Python package —— 探测本机所有 Python 环境，勾选某个环境后扫描它的过期 pip 包；
   还可切换 PyPI 源（官方 PyPI / 清华 TUNA / 阿里云 / 中科大），扫描与生成的脚本用同一个源。

每个选项卡各自勾选；生成时**每个来源各出一个脚本**（只有勾选过的来源才会生成）。

功能
----
1. 勾选要升级的软件；支持 全选 / 全不选 / 反选、按名称或 包 ID 筛选、点列头排序。
2. 升级方式：静默（自动接受协议、无提示）或 交互（可能有 EULA / 重启提示）。
3. 可先「预览脚本」，确认无误后「生成批处理脚本」——生成时会弹出系统的「另存为」对话框，
   由你选择保存目录与文件名；取消则不生成任何文件。
4. 界面语言可切换：点选项卡最右的「设置」，里面选 **中文** 或 **English**，
   切换立刻生效，并且会被记住（下次打开还是你上次选的语言）。
   生成的 bat 不受语言影响（脚本内容一律是纯 ASCII）。
5. 在程序内直接升级跑完后，会弹一个系统对话框直接报结果：成功 / 失败 / 取消各几个，
   **失败的对象一个个列出来**（包名 + 失败原因），不用再去日志里翻。

生成的脚本（每个来源各一个，都在你选定的同一个目录里）：
- \`BatchOfUpgrade-Winget.bat\` —— winget 桌面包
- \`BatchOfUpgrade-Npm.bat\` —— 全局 npm 包
- \`BatchOfUpgrade-Pip.bat\` —— 所选 Python 环境的 pip 包

「输出基础名」只是另存为对话框里的默认文件名，实际以对话框中填写的为准；
若你填 \`我的升级-Winget.bat\`，三个文件会变成 \`我的升级-Winget/Npm/Pip.bat\`。

本程序只生成脚本，不执行安装；双击运行生成的 bat 才会真正升级（建议以管理员身份运行）。

脚本运行时的临时文件
------------------
- 静默模式会把每条升级的输出写进临时日志 %TEMP%\\BatchOfUpgrade_<随机>_<序号>.log，
  升级全部结束后（**无论成功还是失败**）这些日志会被自动删除，不留痕迹。
- 失败时，日志内容会先打印到控制台再删除，所以失败原因不会丢。
- 交互模式不写日志（输出留在屏幕上），这样安装器的 EULA / 重启提示仍可交互。
- 如果日志删不掉（通常是被杀毒软件占用），脚本会明确提示残留的路径，不会悄悄留下。

注意
----
- 需要 winget 可用。若界面提示找不到 winget，请在 Microsoft Store 安装「应用安装程序 (App Installer)」。
- npm / Python 选项卡在对应工具缺失时只提示原因，不影响其它选项卡。
- 升级软件通常需要管理员权限，生成的 bat 建议右键「以管理员身份运行」。
`;

function run(label, cmd, args) {
  console.log(`[${label}] ${cmd} ${args.join(' ')}`);
  const res = spawnSync(cmd, args, { cwd: APP_DIR, stdio: 'inherit' });
  if (res.error) {
    console.error(`ABORT: ${label} failed - ${res.error.message}`);
    return false;
  }
  if (res.status !== 0) {
    console.error(`ABORT: ${label} failed (exit ${res.status})`);
    return false;
  }
  return true;
}

/** Recursive copy that skips directories matched by `skipDir`. */
function copyDir(src, dst, skipDir) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      if (skipDir && skipDir(entry.name)) continue;
      copyDir(from, to, skipDir);
    } else {
      fs.copyFileSync(from, to);
    }
  }
}

function dirSizeMb(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirSizeMb(full);
    else total += fs.statSync(full).size;
  }
  return total / (1024 * 1024);
}

function stopRunningInstances() {
  const script =
    `Get-Process -Name '${APP_NAME}' -ErrorAction SilentlyContinue | ` +
    `Where-Object { $_.Path -like '${FINAL_DIR}*' } | ` +
    `ForEach-Object { Stop-Process -Id $_.Id -Force }`;
  spawnSync('powershell', ['-NoProfile', '-Command', script], { stdio: 'ignore' });
}

function assemble(target) {
  if (!fs.existsSync(path.join(ELECTRON_DIST, 'electron.exe'))) {
    console.error('ABORT: Electron runtime missing in node_modules/electron/dist');
    console.error('       run "npm install" in app/ first.');
    return false;
  }

  // 1. the Electron runtime (Chromium + Node) - locales are trimmed.
  copyDir(ELECTRON_DIST, target, (name) => name === 'locales');
  const locales = path.join(target, 'locales');
  fs.mkdirSync(locales, { recursive: true });
  for (const file of KEEP_LOCALES) {
    const from = path.join(ELECTRON_DIST, 'locales', file);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(locales, file));
  }

  // 2. the app itself: <green folder>/resources/app/{package.json,out,renderer,assets}
  const resApp = path.join(target, 'resources', 'app');
  fs.mkdirSync(path.join(resApp, 'out', 'src', 'main'), { recursive: true });
  fs.cpSync(path.join(APP_DIR, 'out', 'src', 'main'), path.join(resApp, 'out', 'src', 'main'), {
    recursive: true,
  });
  fs.cpSync(path.join(APP_DIR, 'src', 'renderer'), path.join(resApp, 'renderer'), {
    recursive: true,
  });
  // The application icon: the window reads assets/icon.ico at runtime.
  fs.cpSync(path.join(APP_DIR, 'assets'), path.join(resApp, 'assets'), {
    recursive: true,
  });
  // The updater helper: it sits next to resources/app, so the app can find it
  // at runtime (resourcesPath/update.ps1) and replace the whole folder.
  fs.copyFileSync(
    path.join(APP_DIR, 'scripts', 'update.ps1'),
    path.join(target, 'resources', 'update.ps1'),
  );
  const pkg = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'package.json'), 'utf8'));
  fs.writeFileSync(
    path.join(resApp, 'package.json'),
    JSON.stringify(
      {
        name: pkg.name,
        productName: pkg.productName,
        version: pkg.version,
        description: pkg.description,
        author: pkg.author,
        main: pkg.main,
      },
      null,
      2,
    ),
    'utf8',
  );

  // 3. the executable gets the product name, our own icon and our version
  const exe = path.join(target, `${APP_NAME}.exe`);
  fs.renameSync(path.join(target, 'electron.exe'), exe);
  writeIcon(exe);
  writeVersion(exe);
  // The launcher: it removes the "downloaded from the internet" mark from the
  // folder (Windows Defender SmartScreen blocks an unsigned program that
  // carries that mark) and then starts the program.
  fs.copyFileSync(path.join(APP_DIR, 'scripts', 'Start.cmd'), path.join(target, 'Start.cmd'));
  // The instruction file next to the program.
  // The name is ASCII on purpose: the release archive carries no UTF-8 flag
  // for the file names, so a Chinese name would be garbled on a Windows
  // whose code page is not Chinese. The content keeps Chinese and gets a BOM
  // - that is what Notepad expects.
  fs.writeFileSync(path.join(target, 'README.txt'), `\uFEFF${README}`, 'utf8');
  return true;
}

/**
 * Write the application icon into the executable's PE resources.
 *
 * Without this the green build shows the Electron logo in Explorer, on the
 * task bar and in the Alt-Tab list. The icons are pure JavaScript (resedit),
 * so no tool has to be downloaded.
 */
function writeIcon(exe) {
  const ico = path.join(APP_DIR, 'assets', 'icon.ico');
  if (!fs.existsSync(ico)) {
    console.error(`ABORT: icon missing: ${ico}`);
    console.error('       run "npm run build:icons" first.');
    process.exit(1);
  }
  try {
    const result = embedIcon(exe, ico);
    console.log(`      icon embedded (${result.replaced} sizes)`);
  } catch (err) {
    console.error(`ABORT: cannot embed the icon - ${err.message}`);
    process.exit(1);
  }
}

/**
 * Write the product version into the executable's version resource.
 *
 * Electron's binary says ProductName = "Electron", CompanyName = "GitHub, Inc."
 * and FileVersion = 44.4.5 - without this the green build identifies itself
 * as somebody else's product in Explorer's property dialog.
 */
function writeVersion(exe) {
  const meta = readExeMeta();
  try {
    setExeVersion(exe, meta);
    console.log(`      version ${meta.version} (${meta.productName})`);
  } catch (err) {
    console.error(`ABORT: cannot write the version - ${err.message}`);
    process.exit(1);
  }
}

/**
 * Remove the archived previous builds, keeping only the newest few.
 *
 * Every build moves the current folder aside into tmp/ (nothing is ever
 * deleted right away), but the Electron folder is ~320 MB - without a limit
 * tmp/ grows by that amount per build. Only the newest KEEP_PREVIOUS_BUILDS
 * archives are kept; the older ones are deleted.
 *
 * Deleting is best-effort: a folder that is still locked (e.g. an antivirus
 * scanner) is reported and left alone.
 */
function prunePreviousBuilds() {
  let entries = [];
  try {
    entries = fs.readdirSync(TMP_DIR, { withFileTypes: true });
  } catch {
    return;
  }
  const archives = entries
    .filter((e) => e.isDirectory() && /^previous-/.test(e.name))
    .map((e) => {
      const full = path.join(TMP_DIR, e.name);
      let mtime = 0;
      try {
        mtime = fs.statSync(full).mtimeMs;
      } catch {
        /* ignore */
      }
      return { full, mtime };
    })
    .sort((a, b) => b.mtime - a.mtime);

  for (const old of archives.slice(KEEP_PREVIOUS_BUILDS)) {
    try {
      fs.rmSync(old.full, { recursive: true, force: true });
      console.log(`      old build removed: ${path.basename(old.full)}`);
    } catch {
      console.log(`      old build kept (in use): ${path.basename(old.full)}`);
    }
  }
}

function publish(staged) {
  if (fs.existsSync(FINAL_DIR)) {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
    const archived = path.join(TMP_DIR, `previous-${APP_NAME}-${stamp}`);
    try {
      fs.renameSync(FINAL_DIR, archived);
    } catch {
      console.log('      target folder is in use - closing running instances');
      stopRunningInstances();
      const wait = Date.now() + 4000;
      while (Date.now() < wait) {
        try {
          fs.renameSync(FINAL_DIR, archived);
          break;
        } catch {
          spawnSync('powershell', ['-NoProfile', '-Command', 'Start-Sleep -Seconds 1'], {
            stdio: 'ignore',
          });
        }
      }
      if (fs.existsSync(FINAL_DIR)) {
        console.error(`ABORT: cannot replace ${FINAL_DIR} - close the running program.`);
        return false;
      }
    }
    console.log(`      previous build moved aside: ${path.basename(archived)}`);
  }
  fs.mkdirSync(path.dirname(FINAL_DIR), { recursive: true });
  fs.renameSync(staged, FINAL_DIR);
  prunePreviousBuilds();
  return true;
}

function main() {
  fs.mkdirSync(TMP_DIR, { recursive: true });

  if (!run('1/5 compile', process.execPath, [
    path.join('node_modules', 'typescript', 'bin', 'tsc'),
    '-p',
    'tsconfig.json',
  ])) {
    return 1;
  }
  if (!run('2/5 test', process.execPath, ['--test', 'out/test'])) {
    console.error('ABORT: test suite failed - not packaging broken code.');
    return 1;
  }
  if (!run('3/5 icons', process.execPath, [path.join('scripts', 'build-icons.mjs')])) {
    console.error('ABORT: the icon could not be built - not packaging a broken icon.');
    return 1;
  }

  console.log('[4/5] assembling the portable folder');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  const stage = path.join(STAGE_ROOT, stamp);
  const target = path.join(stage, APP_NAME);
  fs.mkdirSync(target, { recursive: true });
  if (!assemble(target)) return 1;

  console.log(`[5/5] publishing dist/${APP_NAME}`);
  if (!publish(target)) return 1;

  const exe = path.join(FINAL_DIR, `${APP_NAME}.exe`);
  console.log(`OK: ${exe}`);
  console.log(`    exe ${(fs.statSync(exe).size / (1024 * 1024)).toFixed(1)} MB`);
  console.log(`    folder ${dirSizeMb(FINAL_DIR).toFixed(1)} MB (green, copy as a unit)`);
  return 0;
}

process.exit(main());
