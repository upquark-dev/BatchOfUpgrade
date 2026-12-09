#!/usr/bin/env python3
"""Scan winget for upgradable packages and generate UpOfWinget.bat.

Workflow (see project AGENTS.md):
  1. Verify winget is available.
  2. Capture `winget upgrade` output and parse it into package records.
  3. Present a numbered menu; user picks which packages to upgrade
     (comma-separated numbers, ranges like 1-5, `all`, or `none`).
  4. Emit an `UpOfWinget.bat` that silently upgrades each selected package,
     auto-accepting package and source agreements.

Parsing note (why this is deterministic across locales):
  The `winget upgrade` table pads each column to the width of its widest value,
  so the gap between two columns can be a *single* space (e.g. the row whose name
  or ID is the longest). Splitting on runs of 2+ spaces therefore breaks. Instead we
  take the 4 right-most whitespace-separated fields (source, available, current, id)
  via `line.rsplit(None, 4)`; the name is whatever remains on the left. Summary lines
  produce fewer than 5 fields and are dropped. IDs always contain a '.', used as a
  sanity filter.

All paths are derived from the project root (this file's grandparent); nothing is
hard-coded to a user/desktop/absolute location.
"""

from __future__ import annotations

import argparse
import functools
import io
import os
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

# --- Project layout -----------------------------------------------------------
# When frozen with PyInstaller (green/portable build) __file__ resolves inside the
# bundle's _internal temp dir, which is the WRONG place to write UpOfWinget.bat.
# In that case the app directory is where the .exe lives, so the generated script
# lands beside the portable folder. When running from source it stays as before:
# this file's grandparent == the project root.
IS_FROZEN = bool(getattr(sys, "frozen", False))
if IS_FROZEN:
    PROJECT_ROOT = Path(sys.executable).resolve().parent
    SRC_DIR = Path(getattr(sys, "_MEIPASS", PROJECT_ROOT))
else:
    SRC_DIR = Path(__file__).resolve().parent
    PROJECT_ROOT = SRC_DIR.parent
DEFAULT_OUTPUT = PROJECT_ROOT / "UpOfWinget.bat"

# Sources winget reports in the last column of `winget upgrade`.
KNOWN_SOURCES = {
    "winget",
    "msstore",
    "powershell",
    "windowsfeatures",
    "disk1",
    "rest",
}

_ID_RE = re.compile(r"^[A-Za-z0-9.,_\-]+$")


@dataclass(frozen=True)
class Upgrade:
    """One upgradable package parsed from `winget upgrade`."""

    name: str
    package_id: str
    current: str
    available: str
    source: str


class WingetError(RuntimeError):
    """Raised when winget is unavailable or fails unexpectedly."""


# --- winget detection & capture ----------------------------------------------
def _winget_candidates() -> list[str]:
    """Ordered executable names/paths to try for invoking winget.

    Deduplicated, preserving order. The bare "winget" is included last so the OS
    resolves the App Execution Alias via CreateProcess even when a *stat* of it is
    blocked (shutil.which/exists can fail on the WindowsApps reparse point).
    """
    cands: list[str] = []
    found = shutil.which("winget")
    if found:
        cands.append(found)
    local = os.environ.get("LOCALAPPDATA")
    if local:
        cands.append(str(Path(local) / "Microsoft" / "WindowsApps" / "winget.exe"))
    cands.append("winget")
    return list(dict.fromkeys(cands))


@functools.lru_cache(maxsize=1)
def resolve_winget() -> str:
    """Return a winget launcher that actually responds to `--version`.

    Probes candidates by *running* them (not by stat/which), because winget is an
    App Execution Alias whose reparse point may be un-stat-able in restricted
    contexts yet still launches fine. The result is only used for *scanning*; the
    generated .bat always invokes `winget` by name (a normal interactive shell has
    it on PATH, and AGENTS.md forbids baking per-user absolute paths into scripts).
    """
    last_err = ""
    for cand in _winget_candidates():
        try:
            proc = subprocess.run(
                [cand, "--version"], capture_output=True, check=False
            )
        except OSError as exc:
            last_err = str(exc)
            continue
        if proc.returncode == 0:
            return cand
        last_err = _decode(proc.stderr).strip() or f"exit {proc.returncode}"
    raise WingetError(
        "winget not found (no candidate responded to --version"
        + (f": {last_err}" if last_err else "")
        + ") - install App Installer from the Microsoft Store."
    )


def winget_version() -> str:
    """Return winget's version string, or raise WingetError if not installed."""
    try:
        proc = subprocess.run(
            [resolve_winget(), "--version"],
            capture_output=True,
            check=False,
        )
    except FileNotFoundError as exc:  # winget not on PATH
        raise WingetError("winget not found on PATH") from exc
    if proc.returncode != 0:
        raise WingetError(
            f"winget --version failed (exit {proc.returncode}): "
            f"{_decode(proc.stderr).strip()}"
        )
    return _decode(proc.stdout).strip()


def capture_upgrade(*, include_unknown: bool = False) -> str:
    """Run `winget upgrade` and return its decoded stdout text.

    `--accept-source-agreements` prevents interactive source prompts.
    `--include-unknown` also lists packages whose current version is unknown.
    """
    cmd = [resolve_winget(), "upgrade", "--accept-source-agreements"]
    if include_unknown:
        cmd.append("--include-unknown")
    proc = subprocess.run(cmd, capture_output=True, check=False)
    # winget may return non-zero (e.g. nothing to upgrade) yet still print a valid
    # table; we parse the stdout regardless and surface stderr only on hard errors.
    out = _decode(proc.stdout)
    if (
        proc.returncode != 0
        and "无可用升级" not in out
        and "No available upgrades" not in out
    ):
        err = _decode(proc.stderr).strip()
        raise WingetError(
            f"winget upgrade failed (exit {proc.returncode}): {err or out.strip()}"
        )
    return out


def _decode(raw: bytes) -> str:
    """Decode winget output (always UTF-8 to a pipe) with a safe fallback."""
    return raw.decode("utf-8", errors="replace")


# --- parsing ------------------------------------------------------------------
def parse_upgrades(text: str) -> list[Upgrade]:
    """Parse `winget upgrade` stdout into Upgrade records.

    Robust to locale (header/summary wording) and to single-space column gaps.
    """
    lines = text.splitlines()
    sep_idx = _find_separator(lines)
    if sep_idx is None:
        return []

    upgrades: list[Upgrade] = []
    for line in lines[sep_idx + 1 :]:
        if not line.strip():
            continue
        fields = line.rsplit(None, 4)
        if len(fields) != 5:
            # summary / trailing note line -> not a package row
            continue
        name, package_id, current, available, source = (f.strip() for f in fields)
        if not _looks_like_package(name, package_id, current, available, source):
            continue
        upgrades.append(Upgrade(name, package_id, current, available, source))
    return upgrades


def _find_separator(lines: list[str]) -> int | None:
    """Index of the dashes line under the header, if present."""
    for i, line in enumerate(lines):
        if re.fullmatch(r"\s*-{10,}\s*", line):
            return i
    return None


def _looks_like_package(
    name: str, package_id: str, current: str, available: str, source: str
) -> bool:
    """Heuristics that accept real data rows and reject header/summary rows."""
    if not name or not package_id:
        return False
    # winget package identifiers always contain a dot and are ASCII-charset safe.
    if "." not in package_id or not _ID_RE.match(package_id):
        return False
    # source column is ASCII from a known set.
    if source not in KNOWN_SOURCES:
        return False
    return True


# --- interactive menu ---------------------------------------------------------
def render_menu(upgrades: list[Upgrade]) -> str:
    """Return the numbered package menu as text."""
    if not upgrades:
        return "No upgradable packages found."
    width = len(str(len(upgrades)))
    out = ["  #   Name", " " + "-" * (width + 3 + 40)]
    for idx, u in enumerate(upgrades, start=1):
        out.append(
            f"  {idx:>{width}}. {u.name}  [{u.current} -> {u.available}]  ({u.source})  id={u.package_id}"
        )
    return "\n".join(out)


def parse_selection(raw: str, total: int) -> list[int]:
    """Parse a selection string into a sorted list of 1-based indices.

    Accepts: 'all', 'none', comma-separated numbers and ranges ('1-3', '1,4,6').
    Returns unique, ascending indices within 1..total.
    Raises ValueError on any unparseable or out-of-range token.
    """
    token = raw.strip().lower()
    if token in ("", "none", "n"):
        return []
    if token in ("all", "a", "*"):
        return list(range(1, total + 1))

    chosen: set[int] = set()
    for part in token.replace(" ", "").split(","):
        if not part:
            continue
        m = re.fullmatch(r"(\d+)(?:-(\d+))?", part)
        if not m:
            raise ValueError(f"invalid selection token: {part!r}")
        start = int(m.group(1))
        end = int(m.group(2)) if m.group(2) is not None else start
        if m.group(2) is not None and end < start:
            start, end = end, start
        for n in range(start, end + 1):
            if n < 1 or n > total:
                raise ValueError(f"selection out of range: {n} (valid 1-{total})")
            chosen.add(n)
    return sorted(chosen)


# --- bat generation -----------------------------------------------------------
# The generated .bat is ASCII-only with CRLF endings so it runs identically under
# any console code page (no Chinese-echo mojibake). IDs and names are ASCII-safe here.

# winget command template inside the :upgrade subroutine, per upgrade mode.
_UPGRADE_CMDS = {
    "silent": (
        'winget upgrade --id "!PID!" --exact --silent --disable-interactivity '
        "--accept-package-agreements --accept-source-agreements"
    ),
    "interactive": (
        'winget upgrade --id "!PID!" --exact --accept-package-agreements '
        "--accept-source-agreements"
    ),
}

_MODE_LABEL = {
    "silent": "silent (auto-accept agreements, no prompts)",
    "interactive": "interactive (may prompt for EULA / restart)",
}


def valid_modes() -> list[str]:
    return list(_UPGRADE_CMDS)


def validate_mode(mode: str) -> str:
    if mode not in _UPGRADE_CMDS:
        raise ValueError(f"unknown upgrade mode {mode!r}; valid: {valid_modes()}")
    return mode


BAT_TEMPLATE_HEADER = (
    "@echo off\r\n"
    "REM Generated by src/winget_upgrade.py on {timestamp}\r\n"
    "REM Upgrade of {count} selected package(s) via winget, mode: {mode_label}.\r\n"
    "setlocal enabledelayedexpansion\r\n"
    "set /a OK=0\r\n"
    "set /a FAIL=0\r\n"
    "set /a TOTAL=0\r\n"
    "echo ==================================================\r\n"
    "echo  UpOfWinget - winget upgrade ({mode_name})\r\n"
    "echo ==================================================\r\n"
    "echo.\r\n"
)

BAT_STEP_FMT = 'call :upgrade "{package_id}" "{name}"\r\n'

BAT_TEMPLATE_FOOTER = (
    "echo.\r\n"
    "echo ==================================================\r\n"
    "echo  Done. Success=!OK!  Failed=!FAIL!  Total=!TOTAL!\r\n"
    "echo ==================================================\r\n"
    # Delayed expansion (!FAIL!): a plain %FAIL% is expanded at parse time and
    # would always read 0, so a failing script would still exit 0.
    "if !FAIL! GTR 0 exit /b 1\r\n"
    "exit /b 0\r\n"
    "\r\n"
    ":upgrade\r\n"
    "set /a TOTAL+=1\r\n"
    'set "PID=%~1"\r\n'
    'set "PNAME=%~2"\r\n'
    "echo [!TOTAL!] Upgrading !PNAME!  (id=!PID!)\r\n"
    "{winget_cmd}\r\n"
    # The failure test is `if not "!ERRORLEVEL!"=="0"` and NOT
    # `if errorlevel 1`: winget reports a failure with a NEGATIVE exit code
    # (-1978335212 for "no applicable installer"), and `if errorlevel 1` only
    # compares against positive values - a failed upgrade would be counted as
    # a success.
    'if not "!ERRORLEVEL!"=="0" (\r\n'
    "  echo    [FAIL] !PNAME!\r\n"
    "  set /a FAIL+=1\r\n"
    ") else (\r\n"
    "  echo    [ OK ] !PNAME!\r\n"
    "  set /a OK+=1\r\n"
    ")\r\n"
    "echo.\r\n"
    "goto :eof\r\n"
)


def _bat_escape(text: str) -> str:
    """Make a value safe to embed in double quotes inside a batch CALL argument.

    Only strip characters that break quoting or line structure; inside double
    quotes, '&', '(', ')' and ',' are literal and need no caret escaping.
    """
    return text.replace('"', "").replace("\r", " ").replace("\n", " ")


def _is_literal_safe(text: str) -> bool:
    """True when the text can travel through a CALL argument list unchanged.

    `call :sub "value"` re-parses its argument list: a literal '!' is eaten by
    the delayed expansion of that second pass and a literal '%' starts a
    variable expansion. A package id with such a character would arrive
    corrupted - and a corrupted id means the WRONG package gets upgraded.
    """
    return "!" not in text and "%" not in text


def _display_label(name: str, package_id: str) -> str:
    """ASCII-safe label for the bat.

    The generated .bat is written as pure ASCII so it runs identically under any
    console code page (no Chinese-echo mojibake). When a package name has non-ASCII
    characters - or characters that the CALL transport would corrupt - fall back
    to the (ASCII) package ID as the human label. The upgrade command itself
    always targets the ID, so behaviour is unaffected.
    """
    if not name.isascii() or not _is_literal_safe(name):
        return package_id
    return name


def render_call_line(u: Upgrade) -> str:
    """Return the single `call :upgrade "id" "label"` line for a package.

    Exposed so the standalone (offline) HTML exporter reuses the exact same
    rendering as render_bat instead of duplicating the logic.

    An empty string is returned for a package whose id cannot survive the CALL
    transport: `call` re-parses its argument list, so a '!' in the id would eat
    the rest of the line and the wrong package would be upgraded.
    """
    if not _is_literal_safe(u.package_id):
        return ""
    return BAT_STEP_FMT.format(
        package_id=_bat_escape(u.package_id),
        name=_bat_escape(_display_label(u.name, u.package_id)),
    )


def render_bat(upgrades: list[Upgrade], *, mode: str = "silent",
               timestamp: str | None = None) -> str:
    """Return the full UpOfWinget.bat content for the given selected packages.

    mode: "silent" (default) or "interactive"; see _UPGRADE_CMDS.

    A package whose id cannot survive the CALL transport is left out and
    reported in a REM line - upgrading a corrupted id would install the wrong
    package.
    """
    validate_mode(mode)
    ts = timestamp or datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    usable = [u for u in upgrades if _is_literal_safe(u.package_id)]
    skipped = len(upgrades) - len(usable)
    header = BAT_TEMPLATE_HEADER.format(
        timestamp=ts, count=len(usable), mode_label=_MODE_LABEL[mode], mode_name=mode,
    )
    parts = [header]
    if skipped:
        parts.append(
            "REM %d package(s) skipped: the id contains characters cmd.exe "
            "cannot transport\r\n" % skipped
        )
    for u in usable:
        parts.append(
            BAT_STEP_FMT.format(
                package_id=_bat_escape(u.package_id),
                name=_bat_escape(_display_label(u.name, u.package_id)),
            )
        )
    parts.append(BAT_TEMPLATE_FOOTER.format(winget_cmd=_UPGRADE_CMDS[mode]))
    return "".join(parts)


def write_bat(content: str, out_path: Path) -> Path:
    out_path = out_path.resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    # newline='' so the CRLF characters in `content` are written verbatim.
    with io.open(out_path, "w", encoding="ascii", newline="") as fh:
        fh.write(content)
    return out_path


# --- CLI ----------------------------------------------------------------------
def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="winget_upgrade",
        description="Scan winget upgrades, pick packages, generate UpOfWinget.bat.",
    )
    p.add_argument(
        "--out",
        type=Path,
        default=DEFAULT_OUTPUT,
        help="Output path for the generated .bat (default: project-root UpOfWinget.bat)",
    )
    p.add_argument(
        "--all",
        action="store_true",
        help="Non-interactive: select every upgradable package.",
    )
    p.add_argument(
        "--include-unknown",
        action="store_true",
        help="Also include packages whose current version is unknown.",
    )
    p.add_argument(
        "--mode",
        choices=valid_modes(),
        default="silent",
        help="Upgrade mode written into the .bat (default: silent).",
    )
    p.add_argument(
        "--list",
        action="store_true",
        dest="just_list",
        help="Only print the upgradable list; do not generate a .bat.",
    )
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    try:
        version = winget_version()
        print(f"[i] winget detected: {version}")
        text = capture_upgrade(include_unknown=args.include_unknown)
    except WingetError as exc:
        print(f"[x] {exc}", file=sys.stderr)
        return 2

    upgrades = parse_upgrades(text)
    if not upgrades:
        print("[i] Nothing to upgrade. No .bat written.")
        return 0

    print(f"[i] {len(upgrades)} upgradable package(s) found.\n")
    print(render_menu(upgrades))

    if args.just_list:
        return 0

    if args.all:
        selected_idx = list(range(1, len(upgrades) + 1))
    else:
        while True:
            raw = input(
                "\nSelect packages to upgrade (numbers / ranges / all / none): "
            )
            try:
                selected_idx = parse_selection(raw, len(upgrades))
                break
            except ValueError as exc:
                print(f"[!] {exc}. Try e.g. '1,3', '2-5', 'all', or 'none'.")

    if not selected_idx:
        print("[i] No packages selected. Nothing written.")
        return 0

    selected = [upgrades[i - 1] for i in selected_idx]
    content = render_bat(selected, mode=args.mode)
    out_path = write_bat(content, args.out)
    print(f"\n[OK] Wrote {len(selected)} upgrade command(s) -> {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
