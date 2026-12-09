/**
 * The single source of truth for "what an upgrade actually runs".
 *
 * Two consumers derive from this spec, so they can never drift apart:
 *   * bat.ts   - renders the same command into the upgrade .bat (!PID! etc.),
 *   * a future in-app runner - executes `args` directly via child_process,
 *     streaming the manager's output back into the UI (no .bat involved).
 *
 * Today the app only WRITES the .bat; it never installs anything. Keeping the
 * argv here means adding in-app execution later is an additive change.
 */
import type { Package, SourceKind } from './packages.js';

export type UpgradeMode = 'silent' | 'interactive';

export interface CommandSpec {
  /** Static batch line template (placeholders !PID!, !NPKG!, !PPKG! ...). */
  batch: string;
  /** argv for a future in-process runner. */
  args: (pkg: Package) => string[];
}

export const SPECS: Record<SourceKind, Record<UpgradeMode, CommandSpec>> = {
  winget: {
    silent: {
      batch:
        'winget upgrade --id "!PID!" --exact --silent --disable-interactivity ' +
        '--accept-package-agreements --accept-source-agreements',
      args: (p) => [
        'upgrade',
        '--id',
        p.id,
        '--exact',
        '--silent',
        '--disable-interactivity',
        '--accept-package-agreements',
        '--accept-source-agreements',
      ],
    },
    interactive: {
      batch:
        'winget upgrade --id "!PID!" --exact ' +
        '--accept-package-agreements --accept-source-agreements',
      args: (p) => [
        'upgrade',
        '--id',
        p.id,
        '--exact',
        '--accept-package-agreements',
        '--accept-source-agreements',
      ],
    },
  },
  npm: {
    // `npm` is a .cmd shim (npm.cmd), not a real executable. Running a batch
    // file from another batch file without `call` transfers control and never
    // returns: the rest of the script is skipped and cmd reports
    // "cannot find the batch file - npm". `call` restores the hand-back.
    // winget (winget.exe) and pip (python.exe -m pip) are real executables and
    // must NOT be prefixed with `call`.
    //
    // !NSPEC! is the install target: "pkg@version", or just "pkg" when the
    // version contains a character that the CALL transport would corrupt.
    silent: {
      // NOT `--silent`: that flag suppresses the error details as well, so a
      // failed upgrade would leave an empty log and the user would never see
      // why it failed. `--loglevel=error` keeps the console quiet but still
      // writes the error into the log file.
      batch:
        'call npm install -g "!NSPEC!" --loglevel=error --no-fund --no-audit',
      args: (p) => [
        'install',
        '-g',
        `${p.id}@${p.latest}`,
        '--loglevel=error',
        '--no-fund',
        '--no-audit',
      ],
    },
    interactive: {
      batch: 'call npm install -g "!NSPEC!" --no-fund --no-audit',
      args: (p) => ['install', '-g', `${p.id}@${p.latest}`, '--no-fund', '--no-audit'],
    },
  },
  pip: {
    // !PSPEC! is the install target: "pkg==version", or just "pkg" when the
    // version contains a character that the CALL transport would corrupt
    // (pip then upgrades to the newest version of the same index).
    silent: {
      batch:
        '"!PYEXE!" !PYARG! -m pip install -U "!PSPEC!" !PINDEX! ' +
        '-q --disable-pip-version-check',
      args: (p) => [
        ...(p.envArg ? [p.envArg] : []),
        '-m',
        'pip',
        'install',
        '-U',
        `${p.id}==${p.latest}`,
        ...(p.indexUrl ? ['-i', p.indexUrl] : []),
        '-q',
        '--disable-pip-version-check',
      ],
    },
    interactive: {
      batch: '"!PYEXE!" !PYARG! -m pip install -U "!PSPEC!" !PINDEX!',
      args: (p) => [
        ...(p.envArg ? [p.envArg] : []),
        '-m',
        'pip',
        'install',
        '-U',
        `${p.id}==${p.latest}`,
        ...(p.indexUrl ? ['-i', p.indexUrl] : []),
      ],
    },
  },
};

export function validModes(): UpgradeMode[] {
  return ['silent', 'interactive'];
}

export function validateMode(mode: string): UpgradeMode {
  if (mode !== 'silent' && mode !== 'interactive') {
    throw new Error(`unknown upgrade mode "${mode}"; valid: ${validModes().join(', ')}`);
  }
  return mode;
}

/** The command spec for a source and mode (mode validated). */
export function upgradeSpec(kind: SourceKind, mode: string): CommandSpec {
  return SPECS[kind][validateMode(mode)];
}

/** Concrete argv for one package, ready to be handed to child_process.spawn. */
export function upgradeArgs(kind: SourceKind, mode: string, pkg: Package): string[] {
  return upgradeSpec(kind, mode).args(pkg);
}
