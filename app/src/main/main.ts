/**
 * Electron main process.
 *
 * Owns everything the renderer is not allowed to touch: spawning winget / npm /
 * pip, parsing their output, and writing the .bat to disk. The renderer
 * (sandboxed, context isolated, no node integration) only talks to this process
 * over a narrow, explicitly exposed IPC surface (see preload.ts).
 *
 * Like every earlier entry point of this project, the app's MAIN job is to write
 * the .bat. On top of that the user may start the upgrade from inside the app -
 * but only after picking the packages and confirming in the native dialog, and
 * the command itself still comes from the one spec (commands.ts).
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { captureUpgrade, applyOnDiskHints, parseUpgrades, wingetVersion } from './engine.js';
import { cleanupStaleLogs } from './cleanup.js';
import { findOnDiskUpgrades, readArpEntriesWithDiagnostics, type OnDiskHint } from './installed.js';
import { detectNpm } from './npm.js';
import { detectPip, findPythons } from './pip.js';
import { buildScripts, writeScripts } from './generate.js';
import { validateMode } from './commands.js';
import { buildRunItems, createRunController, runItems, type RunController, type RunItem } from './runner.js';
import { SOURCE_KINDS, findPipIndex, PIP_INDEXES, type Package, type PythonEnv, type SourceKind } from './packages.js';
import { deriveBaseName, assetPath, resolveAppRoot, resolveUserPath } from './paths.js';
import { windowTitle } from './title.js';
import {
  applyUpdate,
  checkUpdate,
  downloadUpdate,
  manifestUrl,
  updateWorkDir,
  waitForHelper,
} from './updater.js';

let mainWindow: BrowserWindow | null = null;

/**
 * The application icon (window, task bar, Alt-Tab).
 *
 * Windows prefers .ico here; the file is shipped next to the app. If it is
 * missing the window simply falls back to the executable's icon, so this must
 * never be fatal.
 */
function iconPath(): string {
  return assetPath('icon.ico');
}

/** Result of the last scan per source; the renderer selects by package key. */
const lastScan: Record<SourceKind, Package[]> = { winget: [], npm: [], pip: [] };

/** Python environments found on this machine (cached between scans). */
let lastEnvs: PythonEnv[] = [];

/** Directory the generated .bat may be written into. */
function outputRoot(): string {
  return resolveAppRoot(process.execPath, app.getAppPath());
}

/** Directory the scripts were last written into ("open generated location"). */
let lastOutputDir: string | null = null;

/** The upgrade run that is currently in the app (null when idle). */
interface ActiveRun {
  /** The stop state - the same controller the judge uses. */
  controller: RunController;
  /** The commands to run - filled before the run starts. */
  items: RunItem[];
  /** The run was already started (the renderer acknowledges it). */
  started: boolean;
}
let activeRun: ActiveRun | null = null;

/** Releases a confirmed run that the renderer never started. */
let pendingTimer: NodeJS.Timeout | null = null;

/** An update flow is running (checking, downloading, replacing). */
let updateBusy = false;

/** Tell the renderer what the updater is doing. */
function sendUpdateStatus(state: string, extra: Record<string, unknown> = {}): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('update-status', { state, ...extra });
  }
}

/**
 * Show a native message box - attached to the window when there is one.
 *
 * Electron wants either a window or no window at all, never "undefined" as
 * the window. The window may be gone (the user closed it) while the updater
 * is still talking, so the choice is made here and not at every call.
 */
async function messageBox(
  options: Electron.MessageBoxOptions,
): Promise<Electron.MessageBoxReturnValue> {
  if (mainWindow && !mainWindow.isDestroyed()) {
    return dialog.showMessageBox(mainWindow, options);
  }
  return dialog.showMessageBox(options);
}

/**
 * Look for a newer version and - when the user agrees - install it.
 *
 * The check runs in the background at startup: it must never slow the app
 * down, and a machine without internet must still start normally (the check
 * simply fails and nothing happens).
 */
async function runUpdateFlow(manual: boolean): Promise<void> {
  if (updateBusy) return;
  updateBusy = true;
  try {
    sendUpdateStatus('checking');
    const info = await checkUpdate(app.getVersion(), manifestUrl());

    if (!info.ok) {
      // A missing manifest is not a broken updater: the server simply has no
      // update.json yet. Say that instead of showing a raw http error.
      const reason = info.error || '';
      const missing = reason.includes('404');
      const text = missing
        ? '服务器上还没有更新清单（这通常意味着还没有发布过带自动更新的版本）。'
        : reason || '无法连接更新服务器';
      sendUpdateStatus('error', { message: text });
      if (manual) {
        await messageBox({
          type: 'warning',
          title: '检查更新',
          message: '检查更新失败',
          detail: text,
          buttons: ['确定'],
        });
      }
      return;
    }

    if (!info.hasUpdate) {
      sendUpdateStatus('up-to-date', { version: info.latest });
      if (manual) {
        await messageBox({
          type: 'info',
          title: '检查更新',
          message: '已是最新版本',
          detail: `当前版本 ${info.current}`,
          buttons: ['确定'],
        });
      }
      return;
    }

    sendUpdateStatus('available', { version: info.latest, notes: info.notes });
    const choice = await messageBox({
      type: 'info',
      title: '发现新版本',
      message: `发现新版本 ${info.latest}`,
      detail:
        `${info.notes ? `${info.notes}\n\n` : ''}` +
        `当前版本 ${info.current}。立即下载并安装吗？`,
      buttons: ['立即更新', '稍后'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (choice.response !== 0) {
      sendUpdateStatus('idle');
      return;
    }

    // A development run must never replace the Electron binary it sits on.
    if (!app.isPackaged) {
      sendUpdateStatus('error', { message: '开发模式下不执行自动更新' });
      await messageBox({
        type: 'info',
        title: '不执行更新',
        message: '开发模式下不执行自动更新',
        detail: `新版本 ${info.latest} 已经可用，但开发运行不能替换自己。`,
        buttons: ['确定'],
      });
      return;
    }

    sendUpdateStatus('downloading', { version: info.latest, bytes: 0, total: info.size });
    const result = await downloadUpdate(info, updateWorkDir(), (bytes) => {
      sendUpdateStatus('downloading', { version: info.latest, bytes, total: info.size });
    });
    if (!result.ok || !result.file) {
      sendUpdateStatus('error', { message: result.error || '下载失败' });
      await messageBox({
        type: 'error',
        title: '更新失败',
        message: '更新包下载失败',
        detail: result.error || '',
        buttons: ['确定'],
      });
      return;
    }

    // The running application cannot replace itself - the helper takes over
    // after this process is gone.
    const appDir = path.dirname(process.execPath);
    try {
      fs.accessSync(appDir, fs.constants.W_OK);
    } catch {
      sendUpdateStatus('error', { message: '程序目录不可写，无法就地更新' });
      await messageBox({
        type: 'warning',
        title: '无法更新',
        message: '程序目录不可写，无法就地更新',
        detail:
          `请把程序放在一个当前用户可写的目录里（例如 D:\\Tools），或手动下载新版本覆盖。\n\n${appDir}`,
        buttons: ['确定'],
      });
      return;
    }

    sendUpdateStatus('ready', { version: info.latest });
    const again = await messageBox({
      type: 'info',
      title: '更新已下载',
      message: `新版本 ${info.latest} 已下载完成`,
      detail: '重启后生效。现在重启吗？',
      buttons: ['立即重启', '稍后'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (again.response !== 0) {
      sendUpdateStatus('idle');
      return;
    }

    // Hand the job over to the helper. It may only start once it is really
    // running - otherwise the application would quit and nobody would
    // replace anything.
    const handover = applyUpdate(result.file, appDir, process.execPath);
    const helperUp = await waitForHelper(handover.readyFile);
    if (!helperUp) {
      sendUpdateStatus('error', { message: '更新助手未能启动' });
      await messageBox({
        type: 'error',
        title: '更新失败',
        message: '更新助手未能启动',
        detail: '程序没有退出，也没有做任何改动。请手动下载新版本覆盖。',
        buttons: ['确定'],
      });
      return;
    }

    sendUpdateStatus('restarting', { version: info.latest });
    app.quit();
  } finally {
    updateBusy = false;
  }
}

/** Resolve the selected package keys across all three sources. */
function pickAll(selections: Record<string, string[]> | undefined): Package[] {
  const out: Package[] = [];
  for (const kind of SOURCE_KINDS) {
    const keys = new Set((selections?.[kind] ?? []).map(String));
    for (const pkg of lastScan[kind]) {
      if (keys.has(pkg.key)) out.push(pkg);
    }
  }
  return out;
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1000,
    height: 640,
    minWidth: 760,
    minHeight: 480,
    // The title carries the version of the running build (app/package.json).
    title: windowTitle(app.getVersion()),
    backgroundColor: '#f4f5f7',
    // On Windows an .ico gives the best result (task bar, title bar, Alt-Tab).
    // The file ships next to the app: <appRoot>/assets/icon.ico
    icon: iconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // The renderer lives next to package.json: <appRoot>/renderer/index.html
  mainWindow.loadFile(path.join(__dirname, '..', '..', '..', 'renderer', 'index.html'));
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpc(): void {
  ipcMain.handle('scan-winget', async (_event, includeUnknown: unknown) => {
    const version = await wingetVersion();
    const text = await captureUpgrade({ includeUnknown: Boolean(includeUnknown) });
    const parsed = parseUpgrades(text);
    // Cross-check the version winget reports against what is really on disk:
    // an application that updates itself leaves the uninstall registry (the
    // source of winget's "installed version") behind, so winget keeps offering
    // an upgrade that is already installed. The result is only a HINT.
    let hints: OnDiskHint[] = [];
    let hintError = '';
    try {
      const arp = readArpEntriesWithDiagnostics();
      hintError = arp.error;
      hints = findOnDiskUpgrades(parsed, arp.entries);
    } catch (err) {
      hintError = err instanceof Error ? err.message : String(err);
    }
    if (hintError) console.error('[winget] 本机版本核对失败:', hintError);
    lastScan.winget = applyOnDiskHints(parsed, hints);
    return {
      version,
      packages: lastScan.winget,
      hintError,
      hints: hints.map((h) => ({
        id: h.id,
        onDiskVersion: h.onDiskVersion,
        offeredVersion: h.offeredVersion,
        directory: h.directory,
      })),
    };
  });

  ipcMain.handle('scan-npm', async () => {
    const res = await detectNpm();
    if (res.error) {
      lastScan.npm = [];
      return { version: res.version, packages: [], error: res.error };
    }
    lastScan.npm = res.packages;
    return { version: res.version, packages: lastScan.npm };
  });

  ipcMain.handle('scan-pythons', async () => {
    lastEnvs = await findPythons();
    return { envs: lastEnvs, indexes: PIP_INDEXES };
  });

  ipcMain.handle(
    'scan-pip',
    async (_event, payload: { envIds: string[]; indexId: string }) => {
      const wanted = new Set((Array.isArray(payload?.envIds) ? payload.envIds : []).map(String));
      const index = findPipIndex(payload?.indexId);
      if (!lastEnvs.length) lastEnvs = await findPythons();
      const selected = lastEnvs.filter((env) => wanted.has(env.id));
      const results = await Promise.all(
        selected.map(async (env) => ({ env, res: await detectPip(env, index.url) })),
      );
      const packages: Package[] = [];
      const errors: string[] = [];
      for (const { env, res } of results) {
        if (res.error) errors.push(`${env.label}: ${res.error}`);
        packages.push(...res.packages);
      }
      lastScan.pip = packages;
      return { packages, errors, index };
    },
  );

  ipcMain.handle(
    'preview',
    (_event, payload: { selections: Record<string, string[]>; mode: string; base: string }) => {
      const mode = validateMode(payload?.mode ?? 'silent');
      const selected = pickAll(payload?.selections);
      if (!selected.length) throw new Error('请至少选择一个软件');
      const scripts = buildScripts(selected, mode, payload?.base);
      return {
        scripts: scripts.map((s) => ({ kind: s.kind, fileName: s.fileName, content: s.content })),
      };
    },
  );

  ipcMain.handle(
    'generate',
    async (_event, payload: { selections: Record<string, string[]>; mode: string; base: string }) => {
      const mode = validateMode(payload?.mode ?? 'silent');
      const selected = pickAll(payload?.selections);
      if (!selected.length) throw new Error('请至少选择一个软件');
      const scripts = buildScripts(selected, mode, payload?.base);
      // The native save dialog decides the directory and the base name; the
      // other sources are derived from it and land in the same directory.
      const { canceled, filePath } = await dialog.showSaveDialog(mainWindow!, {
        title: '选择保存位置',
        defaultPath: path.join(outputRoot(), scripts[0].fileName),
        filters: [{ name: '批处理脚本', extensions: ['bat'] }],
      });
      if (canceled || !filePath) return { canceled: true, dir: '', scripts: [] };
      const chosen = resolveUserPath(outputRoot(), filePath);
      const dir = path.dirname(chosen);
      const base = deriveBaseName(path.basename(chosen));
      const written = writeScripts(dir, base, selected, mode);
      lastOutputDir = dir;
      return {
        canceled: false,
        dir,
        scripts: written.map((s) => ({ kind: s.kind, fileName: s.fileName, path: s.path, count: s.count })),
      };
    },
  );

  ipcMain.handle('open-folder', async () => {
    const target = lastOutputDir ?? outputRoot();
    if (!fs.existsSync(target)) fs.mkdirSync(target, { recursive: true });
    await shell.openPath(target);
    return { folder: target };
  });

  // ------------------------------------------------------------ in-app upgrade
  // The .bat is the product, but the user may also want the upgrade to run
  // right away. That never happens on its own: the user has to pick the
  // packages and confirm in the native dialog before a single command starts.
  ipcMain.handle(
    'start-upgrade',
    async (_event, selections: Record<string, string[]>) => {
      const selected = pickAll(selections);
      if (!selected.length) throw new Error('请至少选择一个软件');
      if (activeRun) throw new Error('已有升级正在执行，请先等待结束或停止');

      const lines = [
        `即将在程序内直接升级 ${selected.length} 个软件：`,
        '',
        ...selected
          .slice(0, 20)
          .map((p) => `· ${p.name}（${p.current} → ${p.latest}）`),
        selected.length > 20 ? `…以及另外 ${selected.length - 20} 个` : '',
        '',
        '升级会修改系统，部分软件需要管理员权限。',
        '请先保存正在使用的程序；升级过程中的错误会显示在日志面板里。',
      ].filter((l) => l !== '');
      const options = {
        type: 'warning' as const,
        buttons: ['开始升级', '取消'],
        defaultId: 1,
        cancelId: 1,
        title: '确认升级',
        message: `确认立即升级 ${selected.length} 个软件？`,
        detail: lines.join('\n'),
      };
      const { response } = mainWindow
        ? await dialog.showMessageBox(mainWindow, options)
        : await dialog.showMessageBox(options);
      if (response !== 0) return { started: false, canceled: true, items: [] };

      // The commands come from the same spec the .bat is rendered from.
      const items = buildRunItems(selected, 'silent');
      const controller = createRunController();
      activeRun = { controller, items, started: false };
      // The renderer opens its log panel and then starts the run. If that never
      // happens, the pending run must not block the next attempt.
      pendingTimer = setTimeout(() => {
        if (activeRun && !activeRun.started) activeRun = null;
      }, 30000);
      pendingTimer.unref?.();
      return {
        started: true,
        canceled: false,
        items: items.map((i) => ({ key: i.key, label: i.label, command: i.command })),
      };
    },
  );

  // The renderer opens its log panel first and only then starts the run, so
  // that not a single line of output is lost.
  ipcMain.handle('begin-upgrade', async () => {
    const run = activeRun;
    if (!run) throw new Error('没有待执行的升级');
    if (run.started) return { running: true };
    run.started = true;
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    void runItems(run.items, {
      onEvent: (event) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('upgrade-event', event);
        }
      },
      isCancelled: () => run.controller.cancelled,
      onSpawn: (child) => {
        run.controller.child = child;
      },
    }).then(() => {
      run.controller.child = null;
      if (activeRun === run) activeRun = null;
    });
    return { running: true };
  });

  ipcMain.handle('cancel-upgrade', async () => {
    const run = activeRun;
    if (!run) return { canceled: false };
    run.controller.cancel();
    if (!run.started) {
      // the run was confirmed but never started - release it right away
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
      }
      if (activeRun === run) activeRun = null;
    }
    return { canceled: true };
  });

  ipcMain.handle('check-update', async () => {
    void runUpdateFlow(true);
    return { started: true };
  });

  // The renderer may not know the version (it has no node access), so the
  // main process hands over the finished title - the document title and the
  // window title then always carry the same version.
  ipcMain.handle('meta', () => ({
    outputRoot: outputRoot(),
    version: app.getVersion(),
    title: windowTitle(app.getVersion()),
  }));
}

app.whenReady().then(() => {
  // No default menu bar (the Tkinter version had none) - the window is the UI.
  Menu.setApplicationMenu(null);
  // Log files of an interrupted upgrade run stay behind in %TEMP%; remove the
  // stale ones so they cannot pile up over time.
  try {
    const removed = cleanupStaleLogs();
    if (removed.length) console.log(`[cleanup] removed ${removed.length} stale log file(s)`);
  } catch {
    /* never block the start on a cleanup problem */
  }
  registerIpc();
  createWindow();
  // Look for a newer version in the background - never block the start, and
  // a machine without internet simply does not get an update.
  setTimeout(() => {
    void runUpdateFlow(false);
  }, 8000);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  // A running upgrade must not continue in the background without anybody
  // watching its log.
  if (activeRun) activeRun.controller.cancel();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
