/**
 * The result of an in-app upgrade, as a native dialog.
 *
 * Why it exists: after a run the failures used to live ONLY in the log panel -
 * the user had to scroll through the output to find out WHICH packages did not
 * make it and why. The dialog names them.
 *
 * The function is PURE (no Electron, no IO) so the wording can be tested
 * without starting the app - the real dialog is proved by
 * app/scripts/verify-failures.mjs.
 */
import { DEFAULT_LANG, t, type Lang } from './i18n.js';

/** One package that did not make it. */
export interface RunFailure {
  /** The name of the package (as the table showed it). */
  label: string;
  /** Why it failed - the explanation, the output or the exit code. */
  error: string;
}

/** The counters of a finished run. */
export interface RunCounts {
  ok: number;
  failed: number;
  cancelled: number;
  total: number;
}

/** Everything Electron needs to show the dialog. */
export interface RunResultDialog {
  type: 'warning' | 'info';
  title: string;
  message: string;
  detail: string;
  buttons: string[];
}

/**
 * The dialog of a finished run.
 *
 * The message carries the counters, the detail lists the failed packages - one
 * per line, with the reason. A run without a single failure says so instead
 * of showing an empty list.
 */
export function runResultDialog(
  counts: RunCounts,
  failures: RunFailure[],
  lang: Lang = DEFAULT_LANG,
): RunResultDialog {
  const detail = failures.length
    ? failures
        .map((f) => t(lang, 'dlg.runFailedItem', { label: f.label, error: f.error }))
        .join('\n')
    : t(lang, 'dlg.runNoFailures');
  return {
    type: failures.length ? 'warning' : 'info',
    title: t(lang, 'dlg.runTitle'),
    message: t(lang, 'dlg.runSummary', {
      ok: counts.ok,
      failed: counts.failed,
      cancelled: counts.cancelled,
      total: counts.total,
    }),
    detail,
    buttons: [t(lang, 'dlg.ok')],
  };
}
