/**
 * Cleanup of the temporary log files the generated scripts leave behind.
 *
 * The generated .bat writes one log file per package into %TEMP% and deletes
 * them again before it exits. When the script is interrupted (Ctrl+C) or the
 * console window is closed, that cleanup never runs and the files stay behind.
 *
 * The app therefore removes stale leftovers when it starts: only files whose
 * name matches the exact pattern the scripts use
 * (`<产品名>_<digits>_<digits>_<n>.log`) and that have not been touched for a
 * while, so a currently running script is never disturbed.
 *
 * The product was renamed from UpgradeKit to BatchOfUpgrade; the old prefix is
 * still recognised so that leftovers of the previous name do not stay behind.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The exact file name pattern the generated scripts use (both product names). */
export const LOG_FILE_PATTERN = /^(UpgradeKit|BatchOfUpgrade)_\d+_\d+_\d+\.log$/;

/** Files older than this are considered leftovers (default: 1 hour). */
export const STALE_AFTER_MS = 60 * 60 * 1000;

/**
 * Names of the stale log files in `dir`.
 *
 * Exported separately from the deletion so the decision can be unit tested
 * without touching the file system.
 */
export function staleLogNames(
  dir: string,
  now: number = Date.now(),
  maxAgeMs: number = STALE_AFTER_MS,
): string[] {
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const stale: string[] = [];
  for (const name of entries) {
    if (!LOG_FILE_PATTERN.test(name)) continue;
    try {
      const stat = fs.statSync(path.join(dir, name));
      if (now - stat.mtimeMs >= maxAgeMs) stale.push(name);
    } catch {
      /* the file vanished or is locked - not ours to delete */
    }
  }
  return stale;
}

/**
 * Delete the stale log files in the temp directory.
 *
 * Returns the names that were removed. Errors are ignored on purpose: a locked
 * file must not stop the app from starting.
 */
export function cleanupStaleLogs(
  dir: string = os.tmpdir(),
  now: number = Date.now(),
  maxAgeMs: number = STALE_AFTER_MS,
): string[] {
  const removed: string[] = [];
  for (const name of staleLogNames(dir, now, maxAgeMs)) {
    try {
      fs.unlinkSync(path.join(dir, name));
      removed.push(name);
    } catch {
      /* locked or already gone */
    }
  }
  return removed;
}
