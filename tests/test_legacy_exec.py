"""
Real-execution check of the legacy Python version's generated .bat.

The unit tests can only inspect the TEXT. This script runs the generated
script with the real cmd.exe and proves the two properties that only show up
at runtime:

  A) a package whose id contains a '!' or '%' must not be upgraded with a
     corrupted id (the CALL re-parse would eat the rest of the line and the
     wrong package would be installed);
  B) a failing upgrade must produce exit code 1 (the footer used %FAIL%,
     which is expanded at parse time and always reads 0).

Run from the project root:  .venv\\Scripts\\python -m pytest
"""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT / "src"))

import winget_upgrade as wu  # noqa: E402

WORK = PROJECT_ROOT / "tmp" / "test-legacy-exec"


def _run_bat(path: Path) -> tuple[int, str]:
    proc = subprocess.run(
        ["cmd.exe", "/c", str(path)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    return proc.returncode, (proc.stdout or "") + (proc.stderr or "")


def test_generated_bat_skips_an_untransmittable_id() -> None:
    WORK.mkdir(parents=True, exist_ok=True)
    bad = wu.Upgrade(
        name="Weird!Pkg", package_id="we!rd", current="1", available="2", source="winget"
    )
    good = wu.Upgrade(
        name="Bonjour", package_id="Apple.Bonjour", current="1", available="2", source="winget"
    )
    content = wu.render_bat([bad, good], mode="silent", timestamp="t")
    target = WORK / "skipped.bat"
    wu.write_bat(content, target)
    code, out = _run_bat(target)
    assert 'call :upgrade "we!rd"' not in content
    assert "1 package(s) skipped" in content
    # the good package is attempted, the bad one is not
    assert "we!rd" not in out


def test_generated_bat_reports_failure_with_exit_code_1() -> None:
    WORK.mkdir(parents=True, exist_ok=True)
    # A package id that does not exist -> winget fails -> the script must
    # report the failure and exit with code 1.
    pkg = wu.Upgrade(
        name="NoSuchPackage",
        package_id="This.Package.Does.Not.Exist",
        current="1",
        available="2",
        source="winget",
    )
    content = wu.render_bat([pkg], mode="silent", timestamp="t")
    target = WORK / "failing.bat"
    wu.write_bat(content, target)
    code, out = _run_bat(target)
    assert "Failed=1" in out, out
    assert code == 1, f"exit code was {code}\n{out}"
