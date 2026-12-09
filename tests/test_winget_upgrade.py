"""Deterministic validation for winget_upgrade parsing / selection / bat generation.

Per AGENTS.md: input sample, expected output and pass conditions live in the repo.
Run from the project root:  .venv\\Scripts\\python -m pytest
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT / "src"))

import winget_upgrade as wu  # noqa: E402

FIXTURE = PROJECT_ROOT / "tests" / "fixtures" / "winget_upgrade_sample.txt"


@pytest.fixture(scope="module")
def sample_text() -> str:
    return FIXTURE.read_text(encoding="utf-8")


@pytest.fixture(scope="module")
def upgrades(sample_text: str) -> list[wu.Upgrade]:
    return wu.parse_upgrades(sample_text)


def test_fixture_has_expected_row_count(upgrades):
    # The captured machine has 14 upgradable packages (summary said "14 升级可用").
    assert len(upgrades) == 14


def test_summary_lines_are_excluded(upgrades):
    # The two trailing note lines must not become packages.
    assert all(u.source in wu.KNOWN_SOURCES for u in upgrades)
    assert not any("include-unknown" in u.name for u in upgrades)


def test_single_space_gap_longest_name(upgrades):
    # Classic winget pitfall: the row whose NAME is the longest has only ONE space
    # before its ID. rsplit(None, 4) must still recover the correct name and id.
    row = next(u for u in upgrades if u.package_id == "Microsoft.VCRedist.2005.x64")
    assert row.name == "Microsoft Visual C++ 2005 Redistributable (x64)"
    assert row.current == "8.0.56336"
    assert row.available == "8.0.61000"
    assert row.source == "winget"


def test_single_space_gap_longest_id(upgrades):
    # Row whose ID is the longest has only ONE space before the version column.
    row = next(u for u in upgrades if u.package_id == "IDMComputerSolutions,Inc.UltraEdit")
    assert row.name == "UltraEdit"
    assert row.current == "32.1.0.20"
    assert row.available == "33.1.0.27"


def test_id_with_two_spaces_version(upgrades):
    row = next(u for u in upgrades if u.package_id == "Foxit.PhantomPDF.Subscription.MSI")
    assert row.name == "Foxit PDF Editor"
    assert row.current == "2026.1.1.36485"
    assert row.available == "2026.2.1.39815"


def test_non_ascii_name_preserved(upgrades):
    by_id = {u.package_id: u for u in upgrades}
    assert by_id["ByteDance.JianyingPro"].name == "剪映专业版"
    assert by_id["Alibaba.QwenWork.CN"].available == "2.1.0"


def test_all_ids_are_well_formed(upgrades):
    for u in upgrades:
        assert "." in u.package_id
        assert u.name


def test_parse_selection_all_and_none():
    assert wu.parse_selection("all", 3) == [1, 2, 3]
    assert wu.parse_selection("none", 3) == []
    assert wu.parse_selection("", 3) == []


def test_parse_selection_numbers_and_ranges():
    assert wu.parse_selection("1,3,5", 5) == [1, 3, 5]
    assert wu.parse_selection("2-4", 5) == [2, 3, 4]
    assert wu.parse_selection("5-2", 5) == [2, 3, 4, 5]  # reversed range normalised
    assert wu.parse_selection("1,1,2", 3) == [1, 2]      # deduped + sorted


@pytest.mark.parametrize("raw", ["0", "6", "1-9", "x", "1..3"])
def test_parse_selection_rejects_bad(raw):
    with pytest.raises(ValueError):
        wu.parse_selection(raw, 5)


def test_render_bat_shape(upgrades):
    content = wu.render_bat(upgrades[:2], timestamp="2026-01-01 00:00:00")
    assert content.startswith("@echo off\r\n")          # CRLF line endings
    content.encode("ascii")                              # must be pure ASCII
    assert 'call :upgrade "Apple.Bonjour" "Bonjour"' in content
    assert 'call :upgrade "TechSmith.Camtasia" "Camtasia 2025"' in content
    assert ":upgrade" in content
    assert "--silent --disable-interactivity --accept-package-agreements --accept-source-agreements" in content
    assert content.count("call :upgrade") == 2


def test_render_bat_paren_safe_subroutine(upgrades):
    """Regression: a package name containing ')' must not break the if/else block.

    The subroutine must capture args into variables and echo them via delayed
    expansion (!VAR!), so raw %~2 never appears inside the parenthesized block.
    """
    ms = next(u for u in upgrades if u.package_id == "Microsoft.VCRedist.2005.x64")
    assert ")" in ms.name  # this row is the one that triggered the original bug
    content = wu.render_bat([ms])
    assert 'set "PNAME=%~2"' in content
    assert 'set "PID=%~1"' in content
    # inside the if/else blocks we must reference the delayed variable, never %~2
    assert "echo    [FAIL] !PNAME!" in content
    assert "echo    [ OK ] !PNAME!" in content
    # %~2 must appear only in the 'set PNAME=%~2' capture, never in an echo
    assert content.count("%~2") == 1
    assert '--id "!PID!"' in content


def test_render_bat_only_selected(upgrades):
    # Selecting just one package must not emit commands for the others.
    content = wu.render_bat([upgrades[0]])
    assert content.count("call :upgrade") == 1
    assert "TechSmith.Camtasia" not in content


def test_write_bat_roundtrip(tmp_path, upgrades):
    out = wu.write_bat(wu.render_bat(upgrades), tmp_path / "UpOfWinget.bat")
    assert out.exists()
    raw = out.read_bytes()
    assert raw.decode("ascii")                      # ascii-encodable on disk
    assert b"\r\n" in raw                           # CRLF line endings
    assert b"\n" not in raw.replace(b"\r\n", b"")   # no lone LF


def test_default_mode_is_silent(upgrades):
    content = wu.render_bat([upgrades[0]], timestamp="2026-01-01 00:00:00")
    assert "mode: silent (auto-accept agreements, no prompts)" in content
    assert "winget upgrade --id \"!PID!\" --exact --silent --disable-interactivity" in content


def test_interactive_mode_omits_silent_flags(upgrades):
    content = wu.render_bat([upgrades[0]], mode="interactive", timestamp="2026-01-01 00:00:00")
    assert "mode: interactive" in content
    assert "--silent" not in content
    assert "--disable-interactivity" not in content
    assert "winget upgrade --id \"!PID!\" --exact --accept-package-agreements --accept-source-agreements" in content


def test_validate_mode_rejects_unknown():
    assert wu.validate_mode("silent") == "silent"
    with pytest.raises(ValueError):
        wu.validate_mode("bogus")


def test_resolve_winget_probes_candidates(monkeypatch):
    # which/Path.exists are unreliable for the WindowsApps alias, so resolve_winget
    # must actually *run* `--version` on each candidate and keep the first success.
    wu.resolve_winget.cache_clear()
    monkeypatch.setattr(wu.shutil, "which", lambda name: None)
    monkeypatch.setenv("LOCALAPPDATA", str(Path("Z:\\does-not-exist")))
    calls = []

    def fake_run(cmd, capture_output=False, check=False):
        calls.append(cmd[0])
        rc = 0 if cmd[0] == "winget" else 9009  # only the bare name responds
        return type("P", (), {"returncode": rc, "stdout": b"v1.0", "stderr": b""})()

    monkeypatch.setattr(wu.subprocess, "run", fake_run)
    assert wu.resolve_winget() == "winget"
    assert calls[-1] == "winget"
    wu.resolve_winget.cache_clear()


def test_resolve_winget_raises_when_no_candidate_responds(monkeypatch):
    wu.resolve_winget.cache_clear()
    monkeypatch.setattr(wu.shutil, "which", lambda name: None)
    monkeypatch.setenv("LOCALAPPDATA", str(Path("Z:\\does-not-exist")))

    def fake_run(cmd, capture_output=False, check=False):
        raise FileNotFoundError(cmd[0])

    monkeypatch.setattr(wu.subprocess, "run", fake_run)
    with pytest.raises(wu.WingetError):
        wu.resolve_winget()
    wu.resolve_winget.cache_clear()


def test_project_root_follows_exe_when_frozen(monkeypatch):
    """Portable build: the generated .bat must land next to the .exe, not in the bundle."""
    import importlib

    fake_exe = Path("C:/portable/Upgrade/Upgrade.exe")
    monkeypatch.setattr(wu.sys, "frozen", True, raising=False)
    monkeypatch.setattr(wu.sys, "executable", str(fake_exe))
    reloaded = importlib.reload(wu)
    try:
        assert reloaded.PROJECT_ROOT == fake_exe.parent
        assert reloaded.DEFAULT_OUTPUT == fake_exe.parent / "UpOfWinget.bat"
    finally:
        monkeypatch.undo()
        importlib.reload(wu)
    assert wu.IS_FROZEN is False
    assert wu.PROJECT_ROOT == PROJECT_ROOT

def test_label_falls_back_to_id_when_cmd_would_corrupt_it():
    """A '!' or '%' in the name is eaten by the CALL re-parse -> use the id."""
    assert wu._display_label("Typora", "appmakes.Typora") == "Typora"
    assert wu._display_label("Hello!World", "Some.Id") == "Some.Id"
    assert wu._display_label("100% CPU", "Some.Id") == "Some.Id"


def test_package_with_untransmittable_id_is_skipped():
    """A corrupted id would upgrade the WRONG package -> skip it and report it."""
    bad = wu.Upgrade(
        name="Weird!Pkg", package_id="we!rd", current="1", available="2", source="winget"
    )
    good = wu.Upgrade(
        name="Bonjour", package_id="Apple.Bonjour", current="1", available="2", source="winget"
    )
    assert wu.render_call_line(bad) == ""
    bat = wu.render_bat([bad, good], mode="silent", timestamp="t")
    assert 'call :upgrade "we!rd"' not in bat
    assert 'call :upgrade "Apple.Bonjour"' in bat
    assert "1 package(s) skipped" in bat


def test_failure_counter_uses_delayed_expansion():
    """%FAIL% is expanded at parse time (always 0) -> a failure would exit 0."""
    bat = wu.render_bat(
        [wu.Upgrade(name="B", package_id="A.B", current="1", available="2", source="winget")],
        mode="silent",
        timestamp="t",
    )
    assert "if !FAIL! GTR 0 exit /b 1" in bat
    assert "%FAIL%" not in bat
