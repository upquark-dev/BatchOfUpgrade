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
 */

/** What the explanation may mention about the environment. */
export interface PipFailureContext {
  /** The Python environment, e.g. "Python 3.15". */
  pythonLabel?: string;
}

/** The pip error patterns this module understands (first match wins). */
const PATTERNS: {
  re: RegExp;
  explain: (m: RegExpMatchArray, ctx: PipFailureContext) => string;
}[] = [
  {
    // "error: externally-managed-environment" (PEP 668) - uv / distro owned interpreters
    re: /externally[- ]managed[- ]environment/i,
    explain: () =>
      '这个 Python 环境由外部管理（PEP 668，uv 或发行版自带），pip 拒绝直接改动它；' +
      '请在虚拟环境里升级，或加 --break-system-packages 强制安装',
  },
  {
    // A dependency without a distribution:
    //   "No matching distribution found for onnxruntime (from pymupdf)"
    //   "Could not find a version that satisfies the requirement onnxruntime (from pymupdf)"
    // The "(from ...)" names the package that pulls the dependency in - it is
    // NOT "(from versions: none)", which means something else entirely.
    re: /(?:No matching distribution found for|Could not find a version that satisfies the requirement)\s+([^\s(]+)\s+\(from\s+(?!versions)([^\s)]+)\)/,
    explain: (m, ctx) => {
      const missing = m[1];
      const requiredBy = m[2];
      const where = ctx.pythonLabel ? `本机的 ${ctx.pythonLabel}` : '本机';
      const by = requiredBy ? `（由 ${requiredBy} 引入）` : '';
      return (
        `目标版本需要依赖 ${missing}${by}，但${where} 没有它的可用发行版` +
        `——通常是这个依赖还没支持当前的 Python 版本，换一个 Python 环境或等依赖适配即可`
      );
    },
  },
  {
    // The package or the pinned version itself does not exist:
    //   "Could not find a version that satisfies the requirement foo==1.2.3 (from versions: none)"
    re: /(?:Could not find a version that satisfies the requirement|No matching distribution found for)\s+([^\s(]+)/,
    explain: (m) => `源里找不到满足 ${m[1]} 的版本（版本号可能写错了，或这个源没有收录它）`,
  },
  {
    // "Cannot install foo 1.0 and bar 2.0 because these package versions have conflicting dependencies"
    re: /Cannot install\s+(.+?)\s+and\s+(.+?)\s+because these package versions have conflicting dependencies/,
    explain: (m) => `依赖冲突：${m[1]} 与 ${m[2]} 无法同时安装，升级会把现有依赖顶掉`,
  },
  {
    // "Failed building wheel for foo" / "Could not build wheels for foo"
    re: /(?:Failed building wheel for|Could not build wheels for)\s+(\S+)/,
    explain: (m) =>
      `构建 ${m[1]} 的 wheel 失败——本机多半没有 C/C++ 编译工具链；` +
      '如果该包有预编译的二进制版本，装那个通常能绕开',
  },
  {
    re: /No space left on device/i,
    explain: () => '磁盘空间不足，装不下这个包',
  },
  {
    re: /(?:Permission denied|Access is denied)/i,
    explain: () => '权限不足，请以管理员身份运行',
  },
  {
    re: /(?:is not a valid requirement|Invalid requirement)/i,
    explain: () => '升级目标串不合法（包名或版本号里有不能用的字符）',
  },
];

/**
 * The plain language explanation of a failed pip run, or '' when the output
 * matches none of the known patterns (then pip's own wording is the best we
 * have).
 */
export function explainPipFailure(output: string, ctx: PipFailureContext = {}): string {
  if (!output) return '';
  const text = String(output);
  for (const p of PATTERNS) {
    const m = text.match(p.re);
    if (m) {
      const message = p.explain(m, ctx);
      if (message) return message;
    }
  }
  return '';
}
