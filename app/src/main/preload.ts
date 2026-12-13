/**
 * Preload bridge.
 *
 * The renderer runs sandboxed with context isolation, so it has no access to
 * node APIs. Only these calls are exposed - the renderer can ask for a scan of
 * any source, ask for a preview, ask for a .bat to be written, open the output
 * folder and read the output root together with the version of the running
 * build. No filesystem, no child_process, no arbitrary IPC.
 *
 * The in-app upgrade is exposed in three small pieces: the confirmation (the
 * main process shows the native dialog), the start, the stop - and the events
 * the main process streams back. The renderer never sees a command line.
 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('upgradeApi', {
  scanWinget: (includeUnknown: boolean) =>
    ipcRenderer.invoke('scan-winget', Boolean(includeUnknown)),
  scanNpm: () => ipcRenderer.invoke('scan-npm'),
  scanPythons: () => ipcRenderer.invoke('scan-pythons'),
  scanPip: (envIds: string[], indexId: string) =>
    ipcRenderer.invoke('scan-pip', { envIds, indexId }),
  preview: (selections: Record<string, string[]>, mode: string, base: string) =>
    ipcRenderer.invoke('preview', { selections, mode, base }),
  generate: (selections: Record<string, string[]>, mode: string, base: string) =>
    ipcRenderer.invoke('generate', { selections, mode, base }),
  openFolder: () => ipcRenderer.invoke('open-folder'),
  // in-app upgrade: confirm -> begin -> follow the log -> stop
  startUpgrade: (selections: Record<string, string[]>) =>
    ipcRenderer.invoke('start-upgrade', selections),
  beginUpgrade: () => ipcRenderer.invoke('begin-upgrade'),
  cancelUpgrade: () => ipcRenderer.invoke('cancel-upgrade'),
  onUpgradeEvent: (callback: (event: unknown) => void) => {
    const listener = (_event: unknown, payload: unknown) => callback(payload);
    ipcRenderer.on('upgrade-event', listener);
    return () => ipcRenderer.removeListener('upgrade-event', listener);
  },
  meta: () => ipcRenderer.invoke('meta'),
  // the interface language: the main process owns the dictionary and saves the
  // choice, the renderer only asks for another one
  setLang: (lang: string) => ipcRenderer.invoke('set-lang', lang),
  // the updater: the main process owns the dialogs, the renderer only shows
  // the state and can ask for a check
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  onUpdateStatus: (callback: (status: unknown) => void) => {
    const listener = (_event: unknown, payload: unknown) => callback(payload);
    ipcRenderer.on('update-status', listener);
    return () => ipcRenderer.removeListener('update-status', listener);
  },
});
