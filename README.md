<div align="center">

<img src="app/assets/icon-256.png" width="96" alt="BatchOfUpgrade 图标">

# BatchOfUpgrade

**批量升级软件，一份脚本搞定。**

扫描本机 winget / npm / pip 的可升级项，勾选后生成可审阅、可留存的 `.bat` 升级脚本。

[快速开始](#快速开始) · [功能](#功能) · [脚本产物](#脚本产物) · [常见问题](#常见问题) · [从源码构建](#从源码构建)

</div>

---

## 这是什么

Windows 上升级软件，常见做法是打开「设置 → 应用 → 应用更新」逐个点，或者在终端里敲 `winget upgrade` 然后盯着它滚屏。

BatchOfUpgrade 换了个思路：**把升级过程变成一份你可以先看清楚的脚本**。

它做三件事——

1. **扫**：把 winget 桌面包、全局 npm 包、本机 Python 环境的过期 pip 包汇到一张表里；
2. **选**：勾选你真正想升的那些；
3. **生成**：产出一个带成功/失败计数的 `.bat`，你可以先预览再保存，之后想什么时候跑、跑几遍都行。

默认**只生成脚本、不执行安装**。跑不跑、什么时候跑，永远由你决定。

## 快速开始

### 1. 拿到程序

从 [Releases](https://github.com/upquark-dev/BatchOfUpgrade/releases) 下载 **`BatchOfUpgrade-v1.0.1-win-x64.zip`**（约 139 MB），解压后得到一个文件夹。

**整个文件夹就是程序**——拷到任意 Windows 电脑双击 `BatchOfUpgrade.exe` 就能用，目标机**不需要**装 Node.js、Python 或任何依赖。

> ⚠️ 复制时请连同子目录一起拷，别只拷 exe。

也可以自己构建（需要 Node.js ≥ 22.12.0）：

```bash
git clone https://github.com/upquark-dev/BatchOfUpgrade.git
cd BatchOfUpgrade/app
npm install          # 依赖只装进 app/node_modules
npm run package      # 编译 → 跑测试 → 生成图标 → 组装
```

产物在 `dist\BatchOfUpgrade\`。

### 2. 扫一遍

双击打开，三个选项卡对应三个来源：

| 选项卡 | 扫什么 | 需要什么 |
|---|---|---|
| **winget** | 本机已安装的桌面软件 | winget（微软「应用安装程序」/ App Installer） |
| **npm** | 全局 npm 包的过期版本 | npm |
| **Python package** | 指定 Python 环境的过期 pip 包 | Python |

`npm` / `Python package` 所在的机器上没装对应工具时，**只会在那个选项卡里提示原因**，不影响其它选项卡。

扫描时窗口中央会弹出「**扫描中，请耐心等待！**」，扫完自动消失——winget 查询源、npm / pip 查注册表都要花点时间，有这个提示就不会以为程序卡住了。

> 💡 **pip 是按环境扫的**：程序会先探测本机所有 Python 环境（`py -0p`），你勾选哪个环境就扫哪个。生成命令写的是 `py -3.15` 这类机器无关的形式，不写死路径。

### 3. 勾选、生成

![winget 选项卡](docs/screenshot-winget.png)

- 勾选左侧复选框；**全选 / 全不选 / 反选**、**按名称或包 ID 筛选**、**点列头排序**都支持；
- 选升级方式：
  - **静默**（默认）——自动接受协议、不弹任何提示；
  - **交互**——可能弹 EULA / 要求重启，适合需要确认的安装器；
- 点「**预览脚本**」先看看，确认无误再点「**生成批处理脚本**」。

生成时会弹出系统自带的「另存为」对话框，**由你决定存到哪个目录、叫什么名字**。保存后：

- `BatchOfUpgrade-Winget.bat`——winget 桌面包
- `BatchOfUpgrade-Npm.bat`——全局 npm 包
- `BatchOfUpgrade-Pip.bat`——所选 Python 环境的 pip 包

每个来源各一个文件，**只生成你勾选过的来源**。三个文件都落在你选定的同一个目录里。

> 界面上的「输出基础名」只是另存为对话框里的**默认文件名**；实际叫什么，以你在对话框里填的为准。想全部改成中文名也完全可以——三个文件会跟着一起变成 `我的升级-Winget/Npm/Pip.bat`。

### 4. 运行

双击生成的 `.bat`。**建议右键 →「以管理员身份运行」**，很多升级需要管理员权限。

脚本跑完会打印汇总：

```
 Done. Success=3  Failed=1  Total=4
```

失败的那条的日志会**先打印到控制台再删除**，所以原因不会丢。

### 不想用脚本？也可以在程序里直接跑

勾选软件 → 点「**立即升级所选**」→ 原生确认框点「开始升级」，程序会逐包串行执行、实时输出日志，可随时「停止」。

两个前提说清楚：

- **必须你亲自确认**——没有那一下确认，一个命令都不会启动；
- 程序内执行**固定用静默规格**（日志面板不是控制台，需要 EULA / 重启确认的安装器会一直等下去）。这类安装器请双击生成的 `.bat`。

## 功能

### 「本机已有」提示（仅 winget）

有些应用**自己更新**——把新版本装进带版本号的子目录，却不去改卸载注册表里的「已安装版本」记录。于是 winget 会把早就装好的版本再报一次可升级。

BatchOfUpgrade 会交叉核对磁盘上的真实版本目录，对这种情况打一个「**本机已有**」标记提醒你。

- 判定同时满足三条才提示：应用名匹配到注册表条目 → 安装目录里存在**以版本号开头的子目录** → 该子目录版本 **≥ winget 给的可用版本**；
- **宁可漏报也绝不误报**——平铺安装目录的应用永远不会被标记；
- 提示**只是提醒**：包照样留在列表里、照样能勾选，生成的脚本也不变。

### PyPI 源可切换

pip 扫描可以换源：**官方 PyPI（默认）/ 清华 TUNA / 阿里云 / 中科大 USTC**。

扫描和生成脚本用的是**同一个源**，不会出现「扫的时候走官方、装的时候走镜像」的情况。

> 豆瓣镜像已停用，不再提供。

### 脚本长什么样

![脚本预览](docs/screenshot-preview.png)

预览出来的就是最终写盘的内容——每个包一条命令，末尾有成功/失败计数，临时日志跑完即删。

## 脚本产物

每个 `.bat` 都有自己独立的一套成功/失败计数，互不影响。

**静默模式**会把每条升级的输出写进临时日志（`%TEMP%\BatchOfUpgrade_<随机>_<序号>.log`），全部结束后（**无论成功还是失败**）自动删除，不留痕迹；删不掉时会明确打印残留路径，不悄悄留下。

**交互模式**完全不写日志——输出留在屏幕上，这样安装器的 EULA / 重启提示还能正常交互。

### 已知取舍

- **包 ID 里含 `!` 或 `%` 的会被跳过**。cmd 无法安全传输这种字符，传过去会装错包——**装错包比不装更糟**。脚本里会用 `REM` 报告跳过了几个。
- **包版本号里含 `!` 或 `%` 的不锁版本**，按「装到最新版」处理（从同一个索引装，结果与锁版本一致），不写死被破坏的版本串。
- 升级软件通常要管理员权限，建议以管理员身份运行。

## 常见问题

**Q：找不到 winget？**
去微软商店装「应用安装程序（App Installer）」，它自带 winget。

**Q：npm 选项卡提示找不到 npm？**
Windows 上的 npm 是 `npm.cmd` 垫片。程序会**优先找 `npm.cmd` / `npm.exe` / `npm.bat`**，而不是 PATH 上更常见的 `npm.ps1`（PowerShell 里的执行策略经常拦它）。

**Q：能只升某一个来源吗？**
可以。三个选项卡的勾选是累计的，但**只有勾选过的来源才会生成脚本**——不勾 npm，就不会生成 `BatchOfUpgrade-Npm.bat`。

**Q：绿色版有多大？**
约 320 MB。Electron 内置了 Chromium，体积换的是「目标机零依赖」。

**Q：怎么知道自己是第几版？**
看 `BatchOfUpgrade.exe` 的属性（右键 → 属性 → 详细信息）：版本号就是 `app/package.json` 里的 `version`，由打包脚本自动写进去。

**Q：会偷偷装东西吗？**
不会。默认只生成脚本，不执行。程序内直接执行也必须你勾选 + 在原生确认框里点「开始升级」。

## 从源码构建

需要 **Node.js ≥ 22.12.0**（Electron 44 的要求；开发环境用 Node 26 验证过）。

```bash
git clone https://github.com/upquark-dev/BatchOfUpgrade.git
cd BatchOfUpgrade/app
npm install          # 依赖只装进 app/node_modules
npm run package      # 编译 → 跑测试 → 生成图标 → 组装 → 发布
```

产物在 `dist\BatchOfUpgrade\`，整个文件夹即绿色版（同[快速开始](#快速开始)）。

跑测试：

```bash
cd app
npm test             # Node 单测（node:test）
```

legacy 的 Python 版判据（需要项目内 `.venv`）：

```bash
.venv\Scripts\python -m pytest
```

### 目录结构

```
app/                  Electron 桌面版（当前交付形态）
  src/main/           主进程：调 winget/npm/pip、解析输出、渲染脚本
  src/renderer/       渲染层：三个选项卡 / 勾选 / 筛选 / 排序 / 预览
  assets/             应用图标（icon.svg 是唯一真源）
  scripts/            打包脚本 + 判据脚本
  test/               Node 单测
src/                  legacy Python + Tkinter 版（保留，不加新功能）
web/                  早期的网页 UI（已被桌面版取代）
tests/                legacy pytest 判据
```

## 许可

[MIT](LICENSE) © 2026 upquark
