"""Unit tests for the web backend helpers (no server needed).

Run from the project root:  .venv\\Scripts\\python -m pytest
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT / "src"))

import winget_web as ww  # noqa: E402


def test_safe_out_path_default_is_project_root_bat():
    out = ww.safe_out_path(None)
    assert out == (ww.PROJECT_ROOT / "UpOfWinget.bat")
    assert str(out).lower().endswith(".bat")


def test_safe_out_path_forces_bat_extension():
    out = ww.safe_out_path("tmp/out")
    assert out.suffix.lower() == ".bat"
    assert out.parent == (ww.PROJECT_ROOT / "tmp")


def test_safe_out_path_rejects_escape():
    with pytest.raises(ValueError):
        ww.safe_out_path("../../evil.bat")
    with pytest.raises(ValueError):
        ww.safe_out_path(str(Path(ww.PROJECT_ROOT).anchor + "Windows\\evil.bat"))


def test_safe_existing_bat_rejects_nonbat_and_outside():
    with pytest.raises(ValueError):
        ww.safe_existing_bat("src/winget_upgrade.py")  # not .bat
    with pytest.raises(ValueError):
        ww.safe_existing_bat("../../outside.bat")


def test_build_bat_for_writes_selected_packages(tmp_path):
    packages = [
        {"id": "TechSmith.Camtasia", "name": "Camtasia 2025",
         "current": "25.2", "available": "26.2", "source": "winget"},
        {"id": "Anthropic.ClaudeCode", "name": "Claude Code",
         "current": "2.1", "available": "2.2", "source": "winget"},
        {"id": "no_dot_here", "name": "should be ignored"},  # invalid: no '.'
    ]
    # Confine the write inside the project (tmp/), per AGENTS.md §1.
    out = ww.build_bat_for(packages, mode="silent", raw_out="tmp/_test_build.bat")
    try:
        assert out.exists()
        text = out.read_text(encoding="ascii")
        assert text.count("call :upgrade") == 2
        assert "--silent --disable-interactivity" in text
        assert "no_dot_here" not in text
    finally:
        out.unlink(missing_ok=True)


def test_build_bat_for_rejects_empty_selection():
    with pytest.raises(ValueError):
        ww.build_bat_for([{"id": "nodots"}], mode="silent", raw_out="tmp/_none.bat")


def test_build_bat_for_invalid_mode():
    with pytest.raises(ValueError):
        ww.build_bat_for([{"id": "A.B", "name": "A"}], mode="nope", raw_out="tmp/_m.bat")
