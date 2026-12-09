/**
 * The window / page title.
 *
 * The version is the one of the running build (app/package.json), so the title
 * always names the build that is actually open - not a hand kept string that
 * drifts away from the released version.
 *
 * ONE function for both titles: the main process uses it for the BrowserWindow
 * and hands the finished string to the renderer over IPC. The renderer has no
 * node access and cannot import this module, so it never formats the title
 * itself - the window title and the document title can therefore not drift
 * apart.
 */

/** The part of the title behind the version. */
export const TITLE_SUFFIX = '升级脚本生成器';

/** The title without a version - the fallback when none can be determined. */
export const BASE_TITLE = `BatchOfUpgrade · ${TITLE_SUFFIX}`;

/**
 * The full title, e.g. "BatchOfUpgrade 1.0.0 · 升级脚本生成器".
 *
 * An empty / missing version must not leave a dangling separator behind, so
 * the plain base title is returned instead.
 */
export function windowTitle(version: string | undefined | null): string {
  const v = String(version ?? '').trim();
  if (!v) return BASE_TITLE;
  return `BatchOfUpgrade ${v} · ${TITLE_SUFFIX}`;
}
