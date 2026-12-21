/**
 * The interface language.
 *
 * ONE dictionary, two languages, one source of truth:
 *   * `zh` defines the KEYS - the English table is typed as
 *     `Record<MessageKey, string>`, so a missing or misspelled key is a
 *     COMPILE error, not a "this string shows up in English" bug at runtime;
 *   * `t()` does the lookup and fills the placeholders.
 *
 * The renderer has no node access and may not fetch anything (the CSP forbids
 * it), so the main process hands the finished dictionary over IPC - the very
 * same table the native dialogs use, so the window and the dialogs cannot
 * speak two different languages.
 *
 * The generated .bat is NOT translated: it has to stay pure ASCII.
 */

export type Lang = 'zh' | 'en';

/** The languages the app offers (the order is the order in the settings). */
export const LANGS: Lang[] = ['zh', 'en'];

/** The language the app starts in when nothing was chosen yet. */
export const DEFAULT_LANG: Lang = 'zh';

const zh = {
  // --- window / app ------------------------------------------------------------
  'title.suffix': '升级脚本生成器',

  // --- tabs & top bar ----------------------------------------------------------
  'tab.winget': 'winget',
  'tab.npm': 'npm',
  'tab.pip': 'Python 包',
  'tab.settings': '设置',
  'btn.rescan': '重新扫描',
  'label.includeUnknown': '含未知版本 (--include-unknown)',
  'status.preparing': '准备中…',
  'status.separator': '｜',

  // --- python environments -----------------------------------------------------
  'env.label': 'Python 环境：',
  'env.hint': '勾选环境后自动扫描其过期包',
  'env.none': '未检测到 Python 环境',
  'env.selected': '已选 {count} 个环境',
  'index.label': 'PyPI 源：',
  'index.official': '（官方源，不加 -i）',
  'index.default': '官方 PyPI（默认）',
  'index.tuna': '清华 TUNA',
  'index.aliyun': '阿里云',
  'index.ustc': '中科大 USTC',

  // --- filter ------------------------------------------------------------------
  'filter.label': '筛选',
  'filter.placeholder': '按名称 / 包 ID 过滤',
  'filter.hint': '回车或输入即过滤',
  'btn.clear': '清除',

  // --- table -------------------------------------------------------------------
  'col.name': '名称',
  'col.current': '当前版本',
  'col.latest': '可用版本',
  'col.source': '源',
  'col.id': '包 ID',
  'col.package': '包名',
  'col.scope': '作用域',
  'col.env': '环境',
  'col.checkAll': '全选 / 全不选',
  'scope.global': '全局',
  'empty.none': '没有可升级的软件',
  'empty.selectEnv': '请先勾选 Python 环境',
  'row.onDiskTitle': '本机已存在版本 {version}，可能已由应用自身更新',
  'row.onDiskBadge': '本机已有',
  'row.onDiskBadgeTitle': '安装目录中已存在 {version}，升级前建议先确认',

  // --- selection ----------------------------------------------------------------
  'btn.selectAll': '全选',
  'btn.selectNone': '全不选',
  'btn.invert': '反选',
  'sel.count': '已选 {count} 个',
  'sel.hint': '（三个选项卡累计，生成时一起写入脚本）',

  // --- options ------------------------------------------------------------------
  'mode.silent': '静默（自动接受协议，无提示）',
  'mode.interactive': '交互（可能有 EULA / 重启提示）',
  'out.label': '输出基础名：',
  'out.hint': '（另存为对话框的默认名；每个来源一个脚本：{names}）',
  'btn.preview': '预览脚本',
  'btn.generate': '生成批处理脚本',
  'btn.openFolder': '打开生成位置',
  'options.hint': '仅生成脚本，不执行安装。',
  'btn.runNow': '立即升级所选',
  'options.runHint':
    '在程序内直接执行（静默模式），逐包实时输出；需要 EULA / 重启交互时请用生成的脚本。',

  // --- modals -------------------------------------------------------------------
  'modal.previewTitle': '脚本预览（未写入）',
  'modal.runTitle': '升级执行日志',
  'btn.close': '关闭',
  'btn.stop': '停止',
  'scan.hint': '扫描中，请耐心等待！',

  // --- settings -----------------------------------------------------------------
  'settings.title': '设置',
  'settings.language': '语言',
  'settings.languageLabel': '界面语言',
  'settings.updates': '更新',
  'settings.updateLabel': '程序更新',
  'btn.checkUpdate': '检查更新',

  // --- status line --------------------------------------------------------------
  'status.scanningWinget': '扫描中…（winget 查询源需要几秒）',
  'status.scanningNpm': '扫描中…（npm outdated 查询中）',
  'status.scanningPip': '扫描中…（pip 查询中）',
  'status.detectingEnvs': '检测 Python 环境中…',
  'status.wingetFound': 'winget {version}｜发现 {count} 个可升级包',
  'status.npmFound': 'npm {version}｜发现 {count} 个可升级的全局包',
  'status.envFound': '检测到 {count} 个 Python 环境｜勾选后扫描过期包',
  'status.pipFound': '已选 {envs} 个 Python 环境｜{index}｜发现 {count} 个可升级包',
  'status.wingetOnDisk':
    '注意：{ids} 的新版本似乎已在本机（应用自带更新），升级前建议先确认',
  'status.hintFailed': '本机版本核对未生效（读不到安装信息），无法判断是否已存在新版本',
  'status.npmUnavailable': 'npm 不可用：{error}',
  'status.scanFailed': '扫描失败：{error}',
  'status.detectFailed': '检测失败：{error}',
  'status.needSelection': '请先勾选至少一个软件',
  'status.previewFailed': '无法预览：{error}',
  'status.canceledNoFile': '已取消，未生成文件',
  'status.generated': '已生成 {count} 个脚本（{dir}）：{list}',
  'status.generateFailed': '生成失败：{error}',
  'status.openFailed': '无法打开：{error}',
  'status.runCanceled': '已取消，未执行任何升级',
  'status.runStartFailed': '无法启动升级：{error}',
  'status.stopFailed': '无法停止：{error}',
  'status.runDone':
    '升级结束：成功 {ok}，失败 {failed}，取消 {cancelled}（建议重新扫描确认版本）',
  'status.pipErrors': '错误：{errors}',
  'status.languageFailed': '切换语言失败：{error}',
  'count.items': '{count} 条',

  // --- run log ------------------------------------------------------------------
  'run.noExitCode': '无退出码',
  'run.exitCode': '退出码 {code}',
  'run.canceled': '已取消',
  'run.canceledNotExecuted': '已取消，未执行',
  'run.stopRequested': '— 已请求停止 —',
  'run.summary': '完成：成功 {ok}，失败 {failed}，取消 {cancelled}，共 {total}',

  // --- updater ------------------------------------------------------------------
  'update.checking': '正在检查更新…',
  'update.available': '可更新到 {version}',
  'update.downloading': '正在下载更新…',
  'update.ready': '新版本 {version} 已就绪，重启后生效',
  'update.restarting': '正在重启…',
  'update.failed': '更新失败：{message}',

  // --- native dialogs (main process) --------------------------------------------
  'dlg.updateTitle': '检查更新',
  'dlg.updateFailed': '检查更新失败',
  'dlg.ok': '确定',
  'dlg.upToDate': '已是最新版本',
  'dlg.currentVersion': '当前版本 {version}',
  'dlg.noManifest': '服务器上还没有更新清单（这通常意味着还没有发布过带自动更新的版本）。',
  'dlg.noServer': '无法连接更新服务器',
  'dlg.newVersion': '发现新版本',
  'dlg.newVersionMessage': '发现新版本 {version}',
  'dlg.newVersionDetail': '当前版本 {version}。立即下载并安装吗？',
  'dlg.updateNow': '立即更新',
  'dlg.later': '稍后',
  'dlg.devTitle': '不执行更新',
  'dlg.devMessage': '开发模式下不执行自动更新',
  'dlg.devDetail': '新版本 {version} 已经可用，但开发运行不能替换自己。',
  'dlg.downloadTitle': '更新失败',
  'dlg.downloadMessage': '更新包下载失败',
  'dlg.downloadFailed': '下载失败',
  'dlg.readOnlyTitle': '无法更新',
  'dlg.readOnlyMessage': '程序目录不可写，无法就地更新',
  'dlg.readOnlyDetail':
    '请把程序放在一个当前用户可写的目录里（例如 D:\\Tools），或手动下载新版本覆盖。\n\n{dir}',
  'dlg.readyTitle': '更新已下载',
  'dlg.readyMessage': '新版本 {version} 已下载完成',
  'dlg.readyDetail': '重启后生效。现在重启吗？',
  'dlg.restartNow': '立即重启',
  'dlg.helperTitle': '更新失败',
  'dlg.helperMessage': '更新助手未能启动',
  'dlg.helperDetail': '程序没有退出，也没有做任何改动。请手动下载新版本覆盖。',
  'dlg.saveTitle': '选择保存位置',
  'dlg.saveFilter': '批处理脚本',
  'dlg.confirmTitle': '确认升级',
  'dlg.confirmMessage': '确认立即升级 {count} 个软件？',
  'dlg.confirmList': '即将在程序内直接升级 {count} 个软件：',
  'dlg.confirmItem': '· {name}（{current} → {latest}）',
  'dlg.confirmMore': '…以及另外 {count} 个',
  'dlg.confirmWarn1': '升级会修改系统，部分软件需要管理员权限。',
  'dlg.confirmWarn2': '请先保存正在使用的程序；升级过程中的错误会显示在日志面板里。',
  'dlg.startUpgrade': '开始升级',
  'dlg.cancel': '取消',

  // --- the result of an in-app upgrade -----------------------------------------
  'dlg.runTitle': '升级结束',
  'dlg.runSummary': '成功 {ok} 个，失败 {failed} 个，取消 {cancelled} 个，共 {total} 个',
  'dlg.runFailedItem': '· {label}：{error}',
  'dlg.runNoFailures': '没有失败的对象。',
  'run.reasonWithCode': '{reason}（{code}）',

  // --- errors the renderer shows ------------------------------------------------
  'err.selectOne': '请至少选择一个软件',
  'err.runBusy': '已有升级正在执行，请先等待结束或停止',
  'err.noRun': '没有待执行的升级',
  'err.noSavePath': '未选择保存位置',
  'err.outputOutside': '输出路径必须留在程序目录内',

  // --- npm / pip ----------------------------------------------------------------
  'npm.err.notFound': '未找到 npm（PATH 中没有 npm.cmd）',
  'npm.err.callFailed': 'npm 调用失败：{error}',
  'npm.err.parseFailed': 'npm 输出解析失败：{detail}',
  'npm.err.outdatedFailed': 'npm outdated 失败（exit {code}）：{output}',
  'npm.err.noOutput': '无输出',
  'pip.err.cannotRun': '无法运行 {exe} {arg}：{error}',
  'pip.err.listFailed': 'pip list 失败（exit {code}）：{output}',
  'pip.err.parseFailed': 'pip 输出解析失败：{detail}',
  'pip.err.noOutput': '无输出',

  // --- pip failures in plain language --------------------------------------------
  'pip.explain.externallyManaged':
    '这个 Python 环境由外部管理（PEP 668，uv 或发行版自带），pip 拒绝直接改动它；' +
    '请在虚拟环境里升级，或加 --break-system-packages 强制安装',
  'pip.explain.missingDist':
    '目标版本需要依赖 {missing}{by}，但{where}没有它的可用发行版' +
    '——通常是这个依赖还没支持当前的 Python 版本，换一个 Python 环境或等依赖适配即可',
  'pip.explain.requiredBy': '（由 {pkg} 引入）',
  'pip.explain.whereLocal': '本机',
  'pip.explain.whereEnv': '本机的 {label}',
  'pip.explain.noSuchVersion': '源里找不到满足 {pkg} 的版本（版本号可能写错了，或这个源没有收录它）',
  'pip.explain.conflict': '依赖冲突：{a} 与 {b} 无法同时安装，升级会把现有依赖顶掉',
  'pip.explain.wheel':
    '构建 {pkg} 的 wheel 失败——本机多半没有 C/C++ 编译工具链；' +
    '如果该包有预编译的二进制版本，装那个通常能绕开',
  'pip.explain.noSpace': '磁盘空间不足，装不下这个包',
  'pip.explain.permission': '权限不足，请以管理员身份运行',
  'pip.explain.badRequirement': '升级目标串不合法（包名或版本号里有不能用的字符）',
} as const;

/** Every key of the dictionary. */
export type MessageKey = keyof typeof zh;

/**
 * The English table.
 *
 * The type makes the compiler check that every Chinese key exists here too -
 * a forgotten translation does not compile.
 */
const en: Record<MessageKey, string> = {
  'title.suffix': 'Upgrade Script Generator',

  'tab.winget': 'winget',
  'tab.npm': 'npm',
  'tab.pip': 'Python packages',
  'tab.settings': 'Settings',
  'btn.rescan': 'Rescan',
  'label.includeUnknown': 'Include unknown versions (--include-unknown)',
  'status.preparing': 'Preparing...',
  'status.separator': ' | ',

  'env.label': 'Python environments:',
  'env.hint': 'Tick an environment to scan its outdated packages automatically',
  'env.none': 'No Python environment found',
  'env.selected': '{count} environment(s) selected',
  'index.label': 'PyPI index:',
  'index.official': '(official index, no -i flag)',
  'index.default': 'Official PyPI (default)',
  'index.tuna': 'TUNA (Tsinghua)',
  'index.aliyun': 'Aliyun',
  'index.ustc': 'USTC',

  'filter.label': 'Filter',
  'filter.placeholder': 'Filter by name / package ID',
  'filter.hint': 'Type to filter',
  'btn.clear': 'Clear',

  'col.name': 'Name',
  'col.current': 'Installed',
  'col.latest': 'Available',
  'col.source': 'Source',
  'col.id': 'Package ID',
  'col.package': 'Package',
  'col.scope': 'Scope',
  'col.env': 'Environment',
  'col.checkAll': 'Select all / none',
  'scope.global': 'global',
  'empty.none': 'Nothing to upgrade',
  'empty.selectEnv': 'Pick a Python environment first',
  'row.onDiskTitle': 'Version {version} is already on this machine - the app may have updated itself',
  'row.onDiskBadge': 'Already installed',
  'row.onDiskBadgeTitle': 'Version {version} already exists in the install folder - check before upgrading',

  'btn.selectAll': 'Select all',
  'btn.selectNone': 'Clear selection',
  'btn.invert': 'Invert',
  'sel.count': '{count} selected',
  'sel.hint': '(the three tabs add up; all of them go into the scripts)',

  'mode.silent': 'Silent (accepts agreements automatically, no prompts)',
  'mode.interactive': 'Interactive (may show EULA / restart prompts)',
  'out.label': 'Output base name:',
  'out.hint': '(the default name in the save dialog; one script per source: {names})',
  'btn.preview': 'Preview script',
  'btn.generate': 'Generate batch script',
  'btn.openFolder': 'Open output folder',
  'options.hint': 'Only generates the script; it does not install anything.',
  'btn.runNow': 'Upgrade selected now',
  'options.runHint':
    'Runs inside the app (silent mode), live output per package; use the generated script when EULA / restart interaction is needed.',

  'modal.previewTitle': 'Script preview (not written)',
  'modal.runTitle': 'Upgrade log',
  'btn.close': 'Close',
  'btn.stop': 'Stop',
  'scan.hint': 'Scanning, please wait...',

  'settings.title': 'Settings',
  'settings.language': 'Language',
  'settings.languageLabel': 'Interface language',
  'settings.updates': 'Updates',
  'settings.updateLabel': 'Program updates',
  'btn.checkUpdate': 'Check for updates',

  'status.scanningWinget': 'Scanning... (winget asks its sources, this takes a few seconds)',
  'status.scanningNpm': 'Scanning... (npm outdated is running)',
  'status.scanningPip': 'Scanning... (pip is running)',
  'status.detectingEnvs': 'Looking for Python environments...',
  'status.wingetFound': 'winget {version} | {count} upgradable package(s) found',
  'status.npmFound': 'npm {version} | {count} outdated global package(s) found',
  'status.envFound': '{count} Python environment(s) found | tick one to scan its outdated packages',
  'status.pipFound': '{envs} Python environment(s) selected | {index} | {count} upgradable package(s) found',
  'status.wingetOnDisk':
    'note: the new version of {ids} seems to be on this machine already (the app updates itself) - check before upgrading',
  'status.hintFailed':
    'the on-disk version check did not work (no install information) - existing versions cannot be detected',
  'status.npmUnavailable': 'npm is not available: {error}',
  'status.scanFailed': 'Scan failed: {error}',
  'status.detectFailed': 'Detection failed: {error}',
  'status.needSelection': 'Tick at least one package first',
  'status.previewFailed': 'Cannot preview: {error}',
  'status.canceledNoFile': 'Canceled - no file was written',
  'status.generated': '{count} script(s) written to {dir}: {list}',
  'status.generateFailed': 'Generation failed: {error}',
  'status.openFailed': 'Cannot open: {error}',
  'status.runCanceled': 'Canceled - nothing was upgraded',
  'status.runStartFailed': 'Cannot start the upgrade: {error}',
  'status.stopFailed': 'Cannot stop: {error}',
  'status.runDone':
    'Upgrade finished: {ok} succeeded, {failed} failed, {cancelled} canceled (rescan to confirm the versions)',
  'status.pipErrors': 'errors: {errors}',
  'status.languageFailed': 'Cannot switch the language: {error}',
  'count.items': '{count} items',

  'run.noExitCode': 'no exit code',
  'run.exitCode': 'exit code {code}',
  'run.canceled': 'Canceled',
  'run.canceledNotExecuted': 'Canceled - not executed',
  'run.stopRequested': '- stop requested -',
  'run.summary': 'Done: {ok} succeeded, {failed} failed, {cancelled} canceled, {total} total',

  'update.checking': 'Checking for updates...',
  'update.available': 'Can be updated to {version}',
  'update.downloading': 'Downloading the update...',
  'update.ready': 'Version {version} is ready - it takes effect after a restart',
  'update.restarting': 'Restarting...',
  'update.failed': 'Update failed: {message}',

  'dlg.updateTitle': 'Check for updates',
  'dlg.updateFailed': 'The update check failed',
  'dlg.ok': 'OK',
  'dlg.upToDate': 'You are up to date',
  'dlg.currentVersion': 'Current version {version}',
  'dlg.noManifest':
    'The server does not have an update manifest yet (that usually means no version with auto-update was published).',
  'dlg.noServer': 'Cannot reach the update server',
  'dlg.newVersion': 'A new version is available',
  'dlg.newVersionMessage': 'Version {version} is available',
  'dlg.newVersionDetail': 'Current version {version}. Download and install it now?',
  'dlg.updateNow': 'Update now',
  'dlg.later': 'Later',
  'dlg.devTitle': 'No update',
  'dlg.devMessage': 'Auto-update does not run in development mode',
  'dlg.devDetail':
    'Version {version} is available, but a development run cannot replace itself.',
  'dlg.downloadTitle': 'Update failed',
  'dlg.downloadMessage': 'The update package could not be downloaded',
  'dlg.downloadFailed': 'Download failed',
  'dlg.readOnlyTitle': 'Cannot update',
  'dlg.readOnlyMessage': 'The program folder is not writable - no in-place update',
  'dlg.readOnlyDetail':
    'Put the program in a folder the current user may write to (e.g. D:\\Tools), or download the new version over it manually.\n\n{dir}',
  'dlg.readyTitle': 'The update is downloaded',
  'dlg.readyMessage': 'Version {version} has been downloaded',
  'dlg.readyDetail': 'It takes effect after a restart. Restart now?',
  'dlg.restartNow': 'Restart now',
  'dlg.helperTitle': 'Update failed',
  'dlg.helperMessage': 'The update helper did not start',
  'dlg.helperDetail':
    'The program did not quit and nothing was changed. Please download the new version over it manually.',
  'dlg.saveTitle': 'Choose where to save',
  'dlg.saveFilter': 'Batch script',
  'dlg.confirmTitle': 'Confirm the upgrade',
  'dlg.confirmMessage': 'Upgrade {count} package(s) right now?',
  'dlg.confirmList': 'About to upgrade {count} package(s) inside the app:',
  'dlg.confirmItem': '- {name} ({current} -> {latest})',
  'dlg.confirmMore': '...and {count} more',
  'dlg.confirmWarn1': 'The upgrade changes the system; some packages need administrator rights.',
  'dlg.confirmWarn2':
    'Please save the programs you are using; errors during the upgrade show up in the log panel.',
  'dlg.startUpgrade': 'Start the upgrade',
  'dlg.cancel': 'Cancel',

  'dlg.runTitle': 'Upgrade finished',
  'dlg.runSummary': '{ok} succeeded, {failed} failed, {cancelled} canceled, {total} in total',
  'dlg.runFailedItem': '- {label}: {error}',
  'dlg.runNoFailures': 'Nothing failed.',
  'run.reasonWithCode': '{reason} ({code})',

  'err.selectOne': 'Please pick at least one package',
  'err.runBusy': 'An upgrade is already running - wait for it to finish or stop it',
  'err.noRun': 'There is no upgrade waiting to be executed',
  'err.noSavePath': 'No save location was chosen',
  'err.outputOutside': 'The output path must stay inside the program folder',

  'npm.err.notFound': 'npm was not found (there is no npm.cmd on PATH)',
  'npm.err.callFailed': 'npm could not be run: {error}',
  'npm.err.parseFailed': 'The output of npm could not be parsed: {detail}',
  'npm.err.outdatedFailed': 'npm outdated failed (exit {code}): {output}',
  'npm.err.noOutput': 'no output',
  'pip.err.cannotRun': 'Cannot run {exe} {arg}: {error}',
  'pip.err.listFailed': 'pip list failed (exit {code}): {output}',
  'pip.err.parseFailed': 'The output of pip could not be parsed: {detail}',
  'pip.err.noOutput': 'no output',

  'pip.explain.externallyManaged':
    'This Python environment is managed externally (PEP 668 - shipped by uv or by a distribution), ' +
    'so pip refuses to modify it; upgrade inside a virtual environment, or add --break-system-packages to force the install',
  'pip.explain.missingDist':
    'The target version needs {missing}{by}, but {where}has no distribution of it - ' +
    'the dependency usually does not support the running Python version yet; use another Python environment or wait until it is adapted',
  'pip.explain.requiredBy': ' (required by {pkg})',
  'pip.explain.whereLocal': 'this machine',
  'pip.explain.whereEnv': '{label} on this machine',
  'pip.explain.noSuchVersion':
    'The index has no version that satisfies {pkg} (the version number may be wrong, or the index does not carry it)',
  'pip.explain.conflict':
    'Dependency conflict: {a} and {b} cannot be installed together - the upgrade would replace the current dependencies',
  'pip.explain.wheel':
    'Building the wheel of {pkg} failed - this machine probably has no C/C++ toolchain; ' +
    'installing a prebuilt binary version of the package usually works around it',
  'pip.explain.noSpace': 'Not enough disk space for this package',
  'pip.explain.permission': 'Permission denied - please run it as administrator',
  'pip.explain.badRequirement':
    'The upgrade target is invalid (the package name or the version contains unusable characters)',
};

/** All dictionaries, by language. */
export const DICTIONARIES: Record<Lang, Record<MessageKey, string>> = { zh, en };

/** Is this a language the app knows? */
export function isLang(value: unknown): value is Lang {
  return value === 'zh' || value === 'en';
}

/** A language we can use - anything unknown falls back to the default. */
export function normalizeLang(value: unknown): Lang {
  return isLang(value) ? value : DEFAULT_LANG;
}

/** The dictionary of one language (a copy - the caller may not change it). */
export function dictionary(lang: unknown): Record<MessageKey, string> {
  return { ...DICTIONARIES[normalizeLang(lang)] };
}

/** The placeholders of a message: {name} -> name. */
export function placeholders(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/\{(\w+)\}/g)) out.add(m[1]);
  return [...out].sort();
}

/**
 * The text of one message in one language.
 *
 * The placeholders are filled from `params`; a placeholder the caller did not
 * supply stays as it is (so a missing parameter is visible instead of silently
 * becoming "undefined").
 */
export function t(
  lang: unknown,
  key: MessageKey,
  params?: Record<string, string | number>,
): string {
  const dict = DICTIONARIES[normalizeLang(lang)];
  let text = dict[key] ?? DICTIONARIES[DEFAULT_LANG][key] ?? key;
  if (params) {
    text = text.replace(/\{(\w+)\}/g, (whole, name: string) =>
      Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole,
    );
  }
  return text;
}
