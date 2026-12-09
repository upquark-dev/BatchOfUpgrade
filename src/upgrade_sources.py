"""Multi-source out-of-date detection + a combined upgrade .bat.

Three package managers are scanned and turned into one unified list:

  * winget  - Windows desktop apps      (engine reused from src/winget_upgrade.py)
  * npm     - global npm packages       (`npm outdated --global --json`)
  * pip     - packages in a given Python env (`pip list --outdated --format=json`)

The generated .bat has three sections, each with its own subroutine, sharing one
success/failure counter. The winget command strings are NOT re-implemented here -
they are imported from winget_upgrade so the winget behaviour stays single-sourced.

Like every entry point, this only WRITES a .bat; it never runs installs.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import winget_upgrade as wu  # noqa: E402

KINDS = ("winget", "npm", "pip")


@dataclass(frozen=True)
class Item:
    """One out-of-date entry, unified across sources.

    kind    : "winget" | "npm" | "pip"
    target  : command identifier (winget package id / npm name / pip distribution)
    name    : human display name (for winget this is the product name)
    current : installed version
    latest  : available version to upgrade to
    detail  : winget source / npm scope / pip python path
    """
    kind: str
    target: str
    name: str
    current: str
    latest: str
    detail: str = ""


@dataclass
class SourceResult:
    kind: str
    available: bool
    note: str
    items: list[Item] = field(default_factory=list)


def _decode(raw: bytes) -> str:
    return (raw or b"").decode("utf-8", errors="replace")


# --- pure parsers (unit-testable, no subprocess) ------------------------------
def parse_npm_outdated(text: str, *, scope: str = "global") -> list[Item]:
    """Parse `npm outdated --global --json` (object keyed by package name)."""
    text = (text or "").strip()
    if not text:
        return []
    data = json.loads(text)
    items: list[Item] = []
    if isinstance(data, dict):
        for pkg, info in data.items():
            if not isinstance(info, dict):
                continue
            latest = info.get("latest") or info.get("wanted") or ""
            items.append(Item("npm", pkg, pkg, str(info.get("current", "?")),
                              str(latest), scope))
    return items


def parse_pip_outdated(text: str, *, python: str) -> list[Item]:
    """Parse `pip list --outdated --format=json` (array of {name,version,latest_version})."""
    text = (text or "").strip()
    if not text:
        return []
    data = json.loads(text)
    items: list[Item] = []
    if isinstance(data, list):
        for row in data:
            if not isinstance(row, dict) or "name" not in row:
                continue
            items.append(Item("pip", row["name"], row["name"], str(row.get("version", "?")),
                              str(row.get("latest_version", "?")), python))
    return items


# --- live detectors -----------------------------------------------------------
def detect_winget(*, include_unknown: bool) -> SourceResult:
    try:
        wu.winget_version()
    except wu.WingetError as exc:
        return SourceResult("winget", False, str(exc), [])
    try:
        text = wu.capture_upgrade(include_unknown=include_unknown)
    except wu.WingetError as exc:
        return SourceResult("winget", False, str(exc), [])
    items = [Item("winget", u.package_id, u.name, u.current, u.available, u.source)
             for u in wu.parse_upgrades(text)]
    return SourceResult("winget", True, f"{len(items)} 个", items)


def detect_npm() -> SourceResult:
    npm = shutil.which("npm.cmd") or shutil.which("npm")
    if not npm:
        return SourceResult("npm", False, "未找到 npm（PATH 中无 npm.cmd/npm）", [])
    try:
        proc = subprocess.run([npm, "outdated", "--global", "--json"],
                              capture_output=True, check=False)
    except OSError as exc:
        return SourceResult("npm", False, f"npm 调用失败：{exc}", [])
    # npm exits 1 when outdated packages exist; that is normal, so parse stdout.
    out = _decode(proc.stdout)
    try:
        items = parse_npm_outdated(out)
    except json.JSONDecodeError as exc:
        return SourceResult("npm", False, f"npm 输出解析失败：{exc}", [])
    return SourceResult("npm", True, f"{len(items)} 个", items)


def detect_pip(*, python: str | None = None) -> SourceResult:
    py = python or sys.executable
    try:
        proc = subprocess.run([py, "-m", "pip", "list", "--outdated", "--format=json"],
                              capture_output=True, check=False)
    except OSError as exc:
        return SourceResult("pip", False, f"无法调用 {py}：{exc}", [])
    # pip prints an upgrade notice to stderr; the JSON is on stdout.
    out = _decode(proc.stdout)
    try:
        items = parse_pip_outdated(out, python=py)
    except json.JSONDecodeError as exc:
        err = _decode(proc.stderr).strip()
        return SourceResult("pip", False, f"pip 输出解析失败（{py}）：{err or exc}", [])
    return SourceResult("pip", True, f"{len(items)} 个 · {py}", items)


def detect_all(*, include_unknown: bool, pip_python: str | None = None) -> dict[str, SourceResult]:
    return {
        "winget": detect_winget(include_unknown=include_unknown),
        "npm": detect_npm(),
        "pip": detect_pip(python=pip_python),
    }


# --- combined .bat ------------------------------------------------------------
def _esc(text: str) -> str:
    return str(text).replace('"', "").replace("\r", " ").replace("\n", " ")


def build_bat(items: list[Item], *, mode: str = "silent") -> str:
    """Render a multi-section .bat for the selected items (sharing one counter)."""
    if not items:
        raise ValueError("请至少选择一个要升级的项")
    wu.validate_mode(mode)
    winget = [it for it in items if it.kind == "winget"]
    npm = [it for it in items if it.kind == "npm"]
    pip = [it for it in items if it.kind == "pip"]

    ts = wu.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    pip_python = next((it.detail for it in pip if it.detail), "")

    L = ["@echo off\r\n"]
    L.append(f"REM Generated by src/upgrade_sources.py on {ts}\r\n")
    L.append(f"REM winget={len(winget)} npm={len(npm)} pip={len(pip)}  (mode: {mode})\r\n")
    if pip_python:
        L.append(f'set "PYTHON={_esc(pip_python)}"\r\n')
    L.append("setlocal EnableExtensions EnableDelayedExpansion\r\n")
    L.append("set /a OK=0\r\nset /a FAIL=0\r\nset /a TOTAL=0\r\n")
    L.append("echo ==================================================\r\n")
    L.append("echo  UpOfWinget - winget / npm / pip upgrade batch\r\n")
    L.append("echo ==================================================\r\n\r\n")

    if winget:
        L.append("echo ---- winget ----\r\n")
        for it in winget:
            label = it.name if it.name.isascii() else it.target
            L.append(f'call :winget "{_esc(it.target)}" "{_esc(label)}"\r\n')
    if npm:
        L.append("echo ---- npm (global) ----\r\n")
        for it in npm:
            L.append(f'call :npm "{_esc(it.target)}" "{_esc(it.latest)}"\r\n')
    if pip:
        L.append("echo ---- pip ----\r\n")
        for it in pip:
            L.append(f'call :pip "{_esc(it.target)}" "{_esc(it.latest)}"\r\n')

    L.append("\r\necho ==================================================\r\n")
    L.append("echo  Done. Success=!OK!  Failed=!FAIL!  Total=!TOTAL!\r\n")
    L.append("echo ==================================================\r\n")
    L.append("if %FAIL% GTR 0 exit /b 1\r\nexit /b 0\r\n\r\n")

    # :winget - mirrors winget_upgrade's paren-safe delayed-expansion subroutine,
    # with the per-mode command imported from winget_upgrade._UPGRADE_CMDS.
    cmd = wu._UPGRADE_CMDS[mode].replace('"!PID!"', '"!WTID!"')
    L.append(":winget\r\n")
    L.append("set /a TOTAL+=1\r\n")
    L.append('set "WTID=%~1"\r\nset "WTNAME=%~2"\r\n')
    L.append("echo [!TOTAL!] winget: !WTNAME!\r\n")
    L.append(cmd + "\r\n")
    L.append(_count_block("WTNAME"))
    L.append("goto :eof\r\n\r\n")

    L.append(":npm\r\n")
    L.append("set /a TOTAL+=1\r\n")
    L.append('set "NPKG=%~1"\r\nset "NVER=%~2"\r\n')
    L.append("echo [!TOTAL!] npm install -g !NPKG!@!NVER!\r\n")
    L.append("call npm install -g \"!NPKG!@!NVER!\" --no-fund --no-audit\r\n")
    L.append(_count_block("NPKG"))
    L.append("goto :eof\r\n\r\n")

    L.append(":pip\r\n")
    L.append("set /a TOTAL+=1\r\n")
    L.append('set "PPKG=%~1"\r\nset "PVER=%~2"\r\n')
    L.append("echo [!TOTAL!] pip install -U !PPKG!==!PVER!\r\n")
    L.append('"%PYTHON%" -m pip install -U "!PPKG!==!PVER!"\r\n')
    L.append(_count_block("PPKG"))
    L.append("goto :eof\r\n")
    return "".join(L)


def _count_block(var: str) -> str:
    return (
        "if errorlevel 1 (\r\n"
        f"  echo    [FAIL] {var}\r\n  set /a FAIL+=1\r\n"
        ") else (\r\n"
        f"  echo    [ OK ] {var}\r\n  set /a OK+=1\r\n"
        ")\r\necho.\r\n"
    )
