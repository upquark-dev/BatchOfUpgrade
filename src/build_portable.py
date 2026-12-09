#!/usr/bin/env python3
"""Build the green / portable Windows version of the GUI (PyInstaller --onedir).

Run from the project root (AGENTS.md section 2 - fixed interpreter):

    .venv\\Scripts\\python src\\build_portable.py

What it does, in order:
  1. Run the full test suite (`.venv\\Scripts\\python -m pytest`). A failing
     suite aborts the build - a green package is never built from broken code.
  2. Run PyInstaller with the arguments pinned below, so the result is the same
     no matter which agent or model runs this script.
  3. Publish the staged build as `dist\\Upgrade-python\\` (the whole folder is the
     deliverable - copy it as a unit, never just the .exe).
  4. Drop `说明.txt` next to the .exe.

All intermediate artefacts stay under `tmp\\` (AGENTS.md section 1). The previous
`dist\\Upgrade-python` is moved aside into `tmp\\` rather than deleted, so nothing is
destroyed irreversibly.

This is the LEGACY Python build. The canonical deliverable is the Electron app in
`dist\\BatchOfUpgrade\\` (see app/scripts/package-portable.mjs); this script must not
write to that folder.

Build-time dependency: pyinstaller (see requirements.txt). The *runtime* of the
produced program needs nothing - the interpreter and tkinter are bundled.
"""

from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
import time
from pathlib import Path

SRC_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SRC_DIR.parent
APP_NAME = "Upgrade"
ENTRY_POINT = SRC_DIR / "winget_gui.py"

TMP_DIR = PROJECT_ROOT / "tmp"
STAGE_DIST = TMP_DIR / "portable-stage"
WORK_DIR = TMP_DIR / "pyi-build"
SPEC_DIR = TMP_DIR / "pyi-spec"
# Legacy Python build. The project's canonical deliverable folder dist\Upgrade is
# owned by the Electron build (app\scripts\package-portable.mjs) - the legacy build
# publishes next to it under a different name so the two never collide.
FINAL_DIR = PROJECT_ROOT / "dist" / "Upgrade-python"

README = """Upgrade — 绿色便携版（免安装）
================================

本文件夹是绿色便携程序：无需安装 Python 或任何依赖。
整个文件夹可复制到任意 Windows 电脑运行——请连同 `_internal` 子目录一起复制，不要只拷 exe。

运行
----
双击 `Upgrade.exe` 即打开图形界面。

功能
----
1. 扫描本机 winget 可升级的软件（系统需已安装 winget / App Installer）。
2. 勾选要升级的软件；支持 全选 / 全不选 / 反选、按名称或包 ID 筛选、点列头排序。
3. 升级方式：静默（自动接受协议、无提示）或 交互（可能出现 EULA / 重启提示）。
4. 可先「预览脚本」，确认无误后「生成 UpOfWinget.bat」。

生成的 `UpOfWinget.bat` 保存在 `Upgrade.exe` 所在目录（可用「输出文件名」改名）。
本程序只生成脚本，不执行安装；双击运行生成的 bat 才会真正升级（建议以管理员身份运行）。

注意
----
- 需要 winget 可用。若界面提示找不到 winget，请在 Microsoft Store 安装「应用安装程序 (App Installer)」。
- 升级软件通常需要管理员权限，生成的 bat 建议右键「以管理员身份运行」。
"""


def run_tests() -> bool:
    """Run the project's fixed full-test command; return True when it passes."""
    print("[1/3] running tests: .venv\\Scripts\\python -m pytest")
    proc = subprocess.run([sys.executable, "-m", "pytest", "-q"], cwd=PROJECT_ROOT)
    if proc.returncode != 0:
        print("ABORT: test suite failed - not packaging broken code.")
        return False
    return True


def run_pyinstaller() -> bool:
    """Build the portable folder into tmp/portable-stage."""
    print("[2/3] running PyInstaller (--onedir --windowed)")
    cmd = [
        sys.executable, "-m", "PyInstaller",
        "--noconfirm",
        "--name", APP_NAME,
        "--onedir",
        "--windowed",
        "--paths", str(SRC_DIR),
        "--workpath", str(WORK_DIR),
        "--specpath", str(SPEC_DIR),
        "--distpath", str(STAGE_DIST),
        str(ENTRY_POINT),
    ]
    proc = subprocess.run(cmd, cwd=PROJECT_ROOT)
    return proc.returncode == 0


def stop_running_instances() -> None:
    """Close copies of the app running from the target folder.

    Only processes whose executable lives inside dist\\<name> are stopped, so an
    unrelated program that happens to share the file name is left alone.
    """
    script = (
        "Get-Process -Name '{app}' -ErrorAction SilentlyContinue | "
        "Where-Object {{ $_.Path -like '{folder}*' }} | "
        "ForEach-Object {{ Stop-Process -Id $_.Id -Force }}"
    ).format(app=APP_NAME, folder=str(FINAL_DIR))
    try:
        subprocess.run(
            ["powershell", "-NoProfile", "-Command", script],
            capture_output=True, check=False, timeout=60,
        )
    except (OSError, subprocess.SubprocessError):
        pass


def publish() -> Path | None:
    """Move the staged build into dist/<name>, keeping the previous one in tmp/."""
    staged = STAGE_DIST / APP_NAME
    if not (staged / f"{APP_NAME}.exe").exists():
        print(f"ABORT: staged build missing: {staged}")
        return None
    if FINAL_DIR.exists():
        archived = TMP_DIR / f"previous-{APP_NAME}-{time.strftime('%Y%m%d-%H%M%S')}"
        try:
            FINAL_DIR.rename(archived)
        except OSError:
            # A running copy keeps the folder locked - close it and retry once.
            print("      target folder is in use - closing running instances")
            stop_running_instances()
            time.sleep(2)
            try:
                FINAL_DIR.rename(archived)
            except OSError as exc:
                print(f"ABORT: cannot replace {FINAL_DIR}: {exc}")
                print("       close the running program and run this script again.")
                return None
        print(f"      previous build moved aside: {archived.name}")
    FINAL_DIR.parent.mkdir(parents=True, exist_ok=True)
    staged.rename(FINAL_DIR)
    (FINAL_DIR / "说明.txt").write_text(README, encoding="utf-8")
    return FINAL_DIR


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="build_portable", description="打包绿色便携版 (PyInstaller --onedir)")
    p.add_argument("--skip-tests", action="store_true", help="跳过测试（不推荐）")
    args = p.parse_args(argv)

    if not args.skip_tests and not run_tests():
        return 1
    if not run_pyinstaller():
        print("ABORT: PyInstaller failed")
        return 1

    print("[3/3] publishing dist/")
    final = publish()
    if final is None:
        return 1

    exe = final / f"{APP_NAME}.exe"
    size_mb = exe.stat().st_size / (1024 * 1024)
    files = sum(1 for _ in final.rglob("*"))
    print(f"OK: {exe}  ({size_mb:.1f} MB, {files} files in the portable folder)")
    print(f"    deliver the whole folder: {final}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
