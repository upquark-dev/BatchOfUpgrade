/**
 * Explain a pip failure in plain language.
 *
 * pip's own messages are precise but hard to read for people who do not
 * install Python packages every day. The most common case: the newest version
 * of a package needs a dependency that has no distribution for the RUNNING
 * Python version yet. Example (measured on this machine):
 *
 *   ERROR: Could not find a version that satisfies the requirement onnxruntime
 *          (from pymupdf) (from versions: none)
 *   ERROR: No matching distribution found for onnxruntime (from pymupdf)
 *
 * pymupdf 2.x depends on onnxruntime, and onnxruntime has no cp315 wheel - so
 * on Python 3.15 the newest pymupdf simply cannot be installed, no matter how
 * the command is written. The raw pip text says all of that, but only to
 * somebody who knows what a "distribution" is.
 *
 * The function is PURE (no process, no IO) so it can be tested against real pip
 * output samples. It returns an empty string when the output matches nothing
 * known - the caller then keeps pip's own wording.
 *
 * The explanation follows the interface language: the wording comes from the
 * dictionary (i18n.ts), so a Chinese user gets Chinese and an English user
 * gets English.
 */
import { DEFAULT_LANG, t, type Lang } from './i18n.js';

/** What the explanation may mention about the environment. */
export interface PipFailureContext {
  /** The Python environment, e.g. "Python 3.15". */
  pythonLabel?: string;
}

/** The pip error patterns this module understands (first match wins). */
const PATTERNS: {
  re: RegExp;
  explain: (m: RegExpMatchArray, ctx: PipFailureContext, lang: Lang) => string;
}[] = [
  {
    // "error: externally-managed-environment" (PEP 668) - uv / distro owned interpreters
    re: /externally[- ]managed[- ]environment/i,
    explain: (_m, _ctx, lang) => t(lang, 'pip.explain.externallyManaged'),
  },
  {
    // A dependency without a distribution:
    //   "No matching distribution found for onnxruntime (from pymupdf)"
    //   "Could not find a version that satisfies the requirement onnxruntime (from pymupdf)"
    // The "(from ...)" names the package that pulls the dependency in - it is
    // NOT "(from versions: none)", which means something else entirely.
    re: /(?:No matching distribution found for|Could not find a version that satisfies the requirement)\s+([^\s(]+)\s+\(from\s+(?!versions)([^\s)]+)\)/,
    explain: (m, ctx, lang) => {
      const missing = m[1];
      const requiredBy = m[2];
      const where = ctx.pythonLabel
        ? t(lang, 'pip.explain.whereEnv', { label: ctx.pythonLabel })
        : t(lang, 'pip.explain.whereLocal');
      const by = requiredBy ? t(lang, 'pip.explain.requiredBy', { pkg: requiredBy }) : '';
      return t(lang, 'pip.explain.missingDist', { missing, by, where });
    },
  },
  {
    // The package or the pinned version itself does not exist:
    //   "Could not find a version that satisfies the requirement foo==1.2.3 (from versions: none)"
    re: /(?:Could not find a version that satisfies the requirement|No matching distribution found for)\s+([^\s(]+)/,
    explain: (m, _ctx, lang) => t(lang, 'pip.explain.noSuchVersion', { pkg: m[1] }),
  },
  {
    // "Cannot install foo 1.0 and bar 2.0 because these package versions have conflicting dependencies"
    re: /Cannot install\s+(.+?)\s+and\s+(.+?)\s+because these package versions have conflicting dependencies/,
    explain: (m, _ctx, lang) => t(lang, 'pip.explain.conflict', { a: m[1], b: m[2] }),
  },
  {
    // "Failed building wheel for foo" / "Could not build wheels for foo"
    re: /(?:Failed building wheel for|Could not build wheels for)\s+(\S+)/,
    explain: (m, _ctx, lang) => t(lang, 'pip.explain.wheel', { pkg: m[1] }),
  },
  {
    re: /No space left on device/i,
    explain: (_m, _ctx, lang) => t(lang, 'pip.explain.noSpace'),
  },
  {
    re: /(?:Permission denied|Access is denied)/i,
    explain: (_m, _ctx, lang) => t(lang, 'pip.explain.permission'),
  },
  {
    re: /(?:is not a valid requirement|Invalid requirement)/i,
    explain: (_m, _ctx, lang) => t(lang, 'pip.explain.badRequirement'),
  },
];

/**
 * The plain language explanation of a failed pip run, or '' when the output
 * matches none of the known patterns (then pip's own wording is the best we
 * have).
 */
export function explainPipFailure(
  output: string,
  ctx: PipFailureContext = {},
  lang: Lang = DEFAULT_LANG,
): string {
  if (!output) return '';
  const text = String(output);
  for (const p of PATTERNS) {
    const m = text.match(p.re);
    if (m) {
      const message = p.explain(m, ctx, lang);
      if (message) return message;
    }
  }
  return '';
}
