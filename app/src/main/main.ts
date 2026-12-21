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
import { DEFAULT_LANG, dictionary, normalizeLang, t, type Lang } from './i18n.js';
import { detectNpm } from './npm.js';
import { detectPip, findPythons } from './pip.js';
import { buildScripts, writeScripts } from './generate.js';
import { validateMode } from './commands.js';
import { buildRunItems, createRunController, runItems, type RunController, type RunItem } from './runner.js';
import { runResultDialog, type RunCounts, type RunFailure } from './runResult.js';
import { SOURCE_KINDS, findPipIndex, PIP_INDEXES, type Package, type PythonEnv, type SourceKind } from './packages.js';
import { deriveBaseName, assetPath, resolveAppRoot, resolveUserPath } from './paths.js';
import { initialLang, settingsFilePath, writeLang } from './settings.js';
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
 * The interface language.
 *
 * The main process owns it: the native dialogs speak it, and the renderer gets
 * the very same dictionary over IPC - the window and the dialogs can therefore
 * never use two different languages.
 *
 * The choice is saved in the user data folder, so it survives a restart.
 */
let currentLang: Lang = DEFAULT_LANG;

/** The file the language is saved in. */
function settingsFile(): string {
  return settingsFilePath(app.getPath('userData'));
}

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
 * Why a package failed - the same information the log panel shows, in one line.
 *
 * Windows reports the exit status as an unsigned 32 bit value, so a failure
 * like -1978335212 arrives as 2316632084 - it is shown signed, the way the
 * package manager reported it.
 */
function failureReason(
  error: string,
  code: number | null,
  lines: string[] | undefined,
): string {
  const codeText =
    code === null || code === undefined
      ? t(currentLang, 'run.noExitCode')
      : t(currentLang, 'run.exitCode', {
          code: code > 2147483647 ? code - 4294967296 : code,
        });
  if (error) return error;
  // npm reports only an exit code - the last lines of its output say more.
  const tail = (lines ?? [])
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-2)
    .join(' ');
  if (!tail) return codeText;
  const short = tail.length > 120 ? `${tail.slice(0, 117)}...` : tail;
  return t(currentLang, 'run.reasonWithCode', { reason: short, code: codeText });
}

/**
 * The result of an in-app upgrade.
 *
 * The failures used to live only in the log panel - the user had to scroll
 * through the output to find out which packages did not make it. The dialog
 * names them.
 */
async function showRunResult(counts: RunCounts, failures: RunFailure[]): Promise<void> {
  if (!counts.total) return;
  const box = runResultDialog(counts, failures, currentLang);
  await messageBox({
    type: box.type,
    title: box.title,
    message: box.message,
    detail: box.detail,
    buttons: box.buttons,
  });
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
        ? t(currentLang, 'dlg.noManifest')
        : reason || t(currentLang, 'dlg.noServer');
      sendUpdateStatus('error', { message: text });
      if (manual) {
        await messageBox({
          type: 'warning',
          title: t(currentLang, 'dlg.updateTitle'),
          message: t(currentLang, 'dlg.updateFailed'),
          detail: text,
          buttons: [t(currentLang, 'dlg.ok')],
        });
      }
      return;
    }

    if (!info.hasUpdate) {
      sendUpdateStatus('up-to-date', { version: info.latest });
      if (manual) {
        await messageBox({
          type: 'info',
          title: t(currentLang, 'dlg.updateTitle'),
          message: t(currentLang, 'dlg.upToDate'),
          detail: t(currentLang, 'dlg.currentVersion', { version: info.current }),
          buttons: [t(currentLang, 'dlg.ok')],
        });
      }
      return;
    }

    sendUpdateStatus('available', { version: info.latest, notes: info.notes });
    const choice = await messageBox({
      type: 'info',
      title: t(currentLang, 'dlg.newVersion'),
      message: t(currentLang, 'dlg.newVersionMessage', { version: info.latest }),
      detail:
        `${info.notes ? `${info.notes}\n\n` : ''}` +
        t(currentLang, 'dlg.newVersionDetail', { version: info.current }),
      buttons: [t(currentLang, 'dlg.updateNow'), t(currentLang, 'dlg.later')],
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
      sendUpdateStatus('error', { message: t(currentLang, 'dlg.devMessage') });
      await messageBox({
        type: 'info',
        title: t(currentLang, 'dlg.devTitle'),
        message: t(currentLang, 'dlg.devMessage'),
        detail: t(currentLang, 'dlg.devDetail', { version: info.latest }),
        buttons: [t(currentLang, 'dlg.ok')],
      });
      return;
    }

    sendUpdateStatus('downloading', { version: info.latest, bytes: 0, total: info.size });
    const result = await downloadUpdate(info, updateWorkDir(), (bytes) => {
      sendUpdateStatus('downloading', { version: info.latest, bytes, total: info.size });
    });
    if (!result.ok || !result.file) {
      sendUpdateStatus('error', { message: result.error || t(currentLang, 'dlg.downloadFailed') });
      await messageBox({
        type: 'error',
        title: t(currentLang, 'dlg.downloadTitle'),
        message: t(currentLang, 'dlg.downloadMessage'),
        detail: result.error || '',
        buttons: [t(currentLang, 'dlg.ok')],
      });
      return;
    }

    // The running application cannot replace itself - the helper takes over
    // after this process is gone.
    const appDir = path.dirname(process.execPath);
    try {
      fs.accessSync(appDir, fs.constants.W_OK);
    } catch {
      sendUpdateStatus('error', { message: t(currentLang, 'dlg.readOnlyMessage') });
      await messageBox({
        type: 'warning',
        title: t(currentLang, 'dlg.readOnlyTitle'),
        message: t(currentLang, 'dlg.readOnlyMessage'),
        detail: t(currentLang, 'dlg.readOnlyDetail', { dir: appDir }),
        buttons: [t(currentLang, 'dlg.ok')],
      });
      return;
    }

    sendUpdateStatus('ready', { version: info.latest });
    const again = await messageBox({
      type: 'info',
      title: t(currentLang, 'dlg.readyTitle'),
      message: t(currentLang, 'dlg.readyMessage', { version: info.latest }),
      detail: t(currentLang, 'dlg.readyDetail'),
      buttons: [t(currentLang, 'dlg.restartNow'), t(currentLang, 'dlg.later')],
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
      sendUpdateStatus('error', { message: t(currentLang, 'dlg.helperMessage') });
      await messageBox({
        type: 'error',
        title: t(currentLang, 'dlg.helperTitle'),
        message: t(currentLang, 'dlg.helperMessage'),
        detail: t(currentLang, 'dlg.helperDetail'),
        buttons: [t(currentLang, 'dlg.ok')],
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
    // The title carries the version of the running build (app/package.json)
    // and follows the interface language.
    title: windowTitle(app.getVersion(), currentLang),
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
    if (hintError) console.error('[winget] the on-disk version check failed:', hintError);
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
    const res = await detectNpm(currentLang);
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
        selected.map(async (env) => ({ env, res: await detectPip(env, index.url, currentLang) })),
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
      if (!selected.length) throw new Error(t(currentLang, 'err.selectOne'));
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
      if (!selected.length) throw new Error(t(currentLang, 'err.selectOne'));
      const scripts = buildScripts(selected, mode, payload?.base);
      // The native save dialog decides the directory and the base name; the
      // other sources are derived from it and land in the same directory.
      const { canceled, filePath } = await dialog.showSaveDialog(mainWindow!, {
        title: t(currentLang, 'dlg.saveTitle'),
        defaultPath: path.join(outputRoot(), scripts[0].fileName),
        filters: [{ name: t(currentLang, 'dlg.saveFilter'), extensions: ['bat'] }],
      });
      if (canceled || !filePath) return { canceled: true, dir: '', scripts: [] };
      const chosen = resolveUserPath(outputRoot(), filePath, currentLang);
      const dir = path.dirname(chosen);
      const base = deriveBaseName(path.basename(chosen));
      const written = writeScripts(dir, base, selected, mode, currentLang);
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
      if (!selected.length) throw new Error(t(currentLang, 'err.selectOne'));
      if (activeRun) throw new Error(t(currentLang, 'err.runBusy'));

      const lines = [
        t(currentLang, 'dlg.confirmList', { count: selected.length }),
        '',
        ...selected
          .slice(0, 20)
          .map((p) =>
            t(currentLang, 'dlg.confirmItem', {
              name: p.name,
              current: p.current,
              latest: p.latest,
            }),
          ),
        selected.length > 20
          ? t(currentLang, 'dlg.confirmMore', { count: selected.length - 20 })
          : '',
        '',
        t(currentLang, 'dlg.confirmWarn1'),
        t(currentLang, 'dlg.confirmWarn2'),
      ].filter((l) => l !== '');
      const options = {
        type: 'warning' as const,
        buttons: [t(currentLang, 'dlg.startUpgrade'), t(currentLang, 'dlg.cancel')],
        defaultId: 1,
        cancelId: 1,
        title: t(currentLang, 'dlg.confirmTitle'),
        message: t(currentLang, 'dlg.confirmMessage', { count: selected.length }),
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
    if (!run) throw new Error(t(currentLang, 'err.noRun'));
    if (run.started) return { running: true };
    run.started = true;
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }

    // The failures are collected HERE: they are what the result dialog names.
    // The output of every package is kept as well - a failure without an
    // explanation (npm reports only an exit code) still says what happened.
    const failures: RunFailure[] = [];
    const output: Record<string, string[]> = {};
    let counts: RunCounts = { ok: 0, failed: 0, cancelled: 0, total: run.items.length };

    void runItems(run.items, {
      onEvent: (event) => {
        if (event.type === 'output') {
          (output[event.key] ??= []).push(event.text);
        } else if (event.type === 'done') {
          if (!event.ok && !event.cancelled) {
            failures.push({
              label: event.label,
              error: failureReason(event.error, event.code, output[event.key]),
            });
          }
        } else if (event.type === 'summary') {
          counts = {
            ok: event.ok,
            failed: event.failed,
            cancelled: event.cancelled,
            total: event.total,
          };
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('upgrade-event', event);
        }
      },
      isCancelled: () => run.controller.cancelled,
      onSpawn: (child) => {
        run.controller.child = child;
      },
      lang: currentLang,
    }).then(() => {
      run.controller.child = null;
      if (activeRun === run) activeRun = null;
      void showRunResult(counts, failures);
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
  //
  // The dictionary travels with it: the renderer may not fetch anything (the
  // CSP forbids it) and has no node access, so the main process is the one
  // place the words live.
  ipcMain.handle('meta', () => ({
    outputRoot: outputRoot(),
    version: app.getVersion(),
    title: windowTitle(app.getVersion(), currentLang),
    lang: currentLang,
    strings: dictionary(currentLang),
  }));

  // The user picked another language in the settings panel: remember it, tell
  // the window about it and hand the new dictionary back to the renderer.
  ipcMain.handle('set-lang', (_event, lang: unknown) => {
    currentLang = normalizeLang(lang);
    writeLang(settingsFile(), currentLang);
    const title = windowTitle(app.getVersion(), currentLang);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitle(title);
    return { lang: currentLang, strings: dictionary(currentLang), title };
  });
}

app.whenReady().then(() => {
  // No default menu bar (the Tkinter version had none) - the window is the UI.
  Menu.setApplicationMenu(null);
  // The language the user picked last time - read BEFORE the window is created,
  // so the title bar is right from the very first frame.
  currentLang = initialLang(settingsFile());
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
