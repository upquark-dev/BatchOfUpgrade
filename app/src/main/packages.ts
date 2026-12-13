/**
 * The unified package model shared by all three sources.
 *
 * The renderer knows nothing about where a package came from - it renders the
 * same table for winget, npm and pip. Only `kind` and the extra fields differ.
 */
import type { MessageKey } from './i18n.js';

export type SourceKind = 'winget' | 'npm' | 'pip';

export const SOURCE_KINDS: SourceKind[] = ['winget', 'npm', 'pip'];

export interface Package {
  /** Which source this package came from. */
  kind: SourceKind;
  /** Stable identity used for selection (renderer and main process agree on it). */
  key: string;
  /** Command identifier: winget package id / npm package name / pip distribution name. */
  id: string;
  /** Human readable name. */
  name: string;
  /** Installed version ('?' when the manager does not report it). */
  current: string;
  /** The version the upgrade would bring. */
  latest: string;
  /** Extra context for the table: winget source / npm scope / python environment. */
  detail: string;
  /** pip only: id of the environment this package belongs to. */
  env?: string;
  /** pip only: how the interpreter is invoked in a script ('py', 'python', ...). */
  envExe?: string;
  /** pip only: extra launcher argument ('-3.15'), empty when not needed. */
  envArg?: string;
  /** pip only: the PyPI index (mirror) used for this package, '' = official. */
  indexUrl?: string;
  /**
   * winget only: the version that is already on disk although winget still
   * offers an "upgrade" (the application updates itself and never updates the
   * uninstall registry). Purely informational - the package stays listed as
   * upgradable.
   */
  onDiskVersion?: string;
}

/** A Python interpreter found on this machine. */
export interface PythonEnv {
  /** Stable key used to map packages back to their environment. */
  id: string;
  /** Display label, e.g. "Python 3.15". */
  label: string;
  /** Absolute path of the interpreter (for display and for direct execution). */
  executable: string;
  /** How to invoke it from a script: 'py' | 'python' | 'python3' | absolute path. */
  exe: string;
  /** Extra launcher argument, e.g. '-3.15' (empty for plain `python`). */
  arg: string;
}

/** Section titles used in the generated script. */
export const SECTION_TITLES: Record<SourceKind, string> = {
  winget: 'winget',
  npm: 'npm (global)',
  pip: 'pip',
};

/**
 * The PyPI index (mirror) the pip source may use.
 *
 * The first entry is the official index (no -i flag at all); the others are the
 * Chinese mirrors that are actually reachable. The Douban mirror
 * (pypi.douban.com) is NOT offered - it does not answer any more.
 *
 * The id is what travels through the IPC, the url is what ends up in the
 * generated command.
 */
export interface PipIndex {
  id: string;
  /**
   * The dictionary key of the display name.
   *
   * The name is not a fixed string: the renderer translates it, so the index
   * list follows the interface language even when the language changes while
   * the app is open.
   */
  labelKey: MessageKey;
  /** Empty for the official index. */
  url: string;
}

export const PIP_INDEXES: PipIndex[] = [
  { id: 'default', labelKey: 'index.default', url: '' },
  { id: 'tuna', labelKey: 'index.tuna', url: 'https://pypi.tuna.tsinghua.edu.cn/simple/' },
  { id: 'aliyun', labelKey: 'index.aliyun', url: 'https://mirrors.aliyun.com/pypi/simple/' },
  { id: 'ustc', labelKey: 'index.ustc', url: 'https://pypi.mirrors.ustc.edu.cn/simple/' },
];

/** Look up an index by id; unknown ids fall back to the official index. */
export function findPipIndex(id: string | null | undefined): PipIndex {
  return PIP_INDEXES.find((i) => i.id === id) ?? PIP_INDEXES[0];
}
