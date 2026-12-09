r"""Winget upgrade tool - native desktop GUI (Tkinter, standard library only).

A portable, no-install UI over the same engine used by the CLI and web versions:
  * scans `winget upgrade` (reuses src/winget_upgrade.py for parsing),
  * lists upgradable packages with checkboxes + select all/none/invert,
  * filter box + sortable columns,
  * upgrade mode (silent / interactive), include-unknown toggle, output path,
  * preview the script, and "Generate UpOfWinget.bat" via winget_upgrade.render_bat.

It does NOT run installs - it only writes the .bat, like every other entry point.

This module imports safely without a display (only run() opens a window). A
headless `--check` mode scans and prints counts for automated verification.

Run (double-click) the launcher, or:
  .venv\Scripts\pythonw.exe src\winget_gui.py
  .venv\Scripts\python.exe  src\winget_gui.py --check     # no window
"""

from __future__ import annotations

import argparse
import re
import sys
import threading
from pathlib import Path

# Reuse the single canonical engine (parsing + bat generation).
sys.path.insert(0, str(Path(__file__).resolve().parent))
import winget_upgrade as wu  # noqa: E402

PROJECT_ROOT = wu.PROJECT_ROOT.resolve()
DEFAULT_OUT_NAME = "UpOfWinget.bat"


# --- pure, testable helpers ---------------------------------------------------
def safe_out_path(raw: str | None) -> Path:
    """Resolve an output path forced under the project root with a .bat suffix."""
    name = (raw or "").strip() or DEFAULT_OUT_NAME
    candidate = Path(name)
    if not candidate.is_absolute():
        candidate = PROJECT_ROOT / candidate
    resolved = candidate.resolve()
    if resolved != PROJECT_ROOT and PROJECT_ROOT not in resolved.parents:
        raise ValueError("输出路径必须留在项目目录内")
    if resolved.suffix.lower() != ".bat":
        resolved = resolved.with_suffix(".bat")
    return resolved


def order_selection(all_upgrades: list[wu.Upgrade], checked: set[int]) -> list[wu.Upgrade]:
    """Return selected Upgrade objects in their original (scan) order."""
    return [u for i, u in enumerate(all_upgrades) if i in checked]


def scan_records(*, include_unknown: bool) -> tuple[str, list[wu.Upgrade]]:
    """Run winget scan; return (version, upgrades). Raises WingetError on failure."""
    version = wu.winget_version()
    text = wu.capture_upgrade(include_unknown=include_unknown)
    return version, wu.parse_upgrades(text)


def render_content(selected: list[wu.Upgrade], *, mode: str) -> str:
    """Return the .bat text for a selection without writing it (preview)."""
    if not selected:
        raise ValueError("请至少选择一个软件")
    wu.validate_mode(mode)
    return wu.render_bat(selected, mode=mode)


def generate_bat(selected: list[wu.Upgrade], *, mode: str, out_raw: str | None) -> Path:
    """Render + write the .bat for the given selection (engine reused here)."""
    content = render_content(selected, mode=mode)
    return wu.write_bat(content, safe_out_path(out_raw))


def version_key(s: str):
    """Natural sort key for version-like strings (dots/underscores/dashes/plus)."""
    key = []
    for part in re.split(r"[._\-+]", str(s).strip()):
        key.append((0, int(part), "") if part.isdigit() else (1, 0, part.lower()))
    return key


def _sort_field(col: str, u: wu.Upgrade):
    if col in ("cur", "avail"):
        return version_key(getattr(u, "current" if col == "cur" else "available"))
    return str(getattr(u, "name" if col == "name" else "package_id" if col == "id" else "source")).lower()


# --- GUI ----------------------------------------------------------------------
def run() -> int:
    import tkinter as tk
    from tkinter import ttk, messagebox
    from tkinter.scrolledtext import ScrolledText

    BOX = "\u2610"    # ballot box
    TICK = "\u2611"   # box with check

    class App(tk.Tk):
        def __init__(self) -> None:
            super().__init__()
            self.title("winget 升级脚本生成器")
            self.geometry("1000x640")
            self.minsize(760, 480)
            self.upgrades: list[wu.Upgrade] = []
            self.checked: set[int] = set()
            self._busy = False
            self._sort_col = ""
            self._sort_rev = False
            self._build()
            self._rescan()

        # --- layout
        def _build(self) -> None:
            self.mode = tk.StringVar(value="silent")
            self.include_unknown = tk.BooleanVar(value=False)
            self.out_path = tk.StringVar(value=DEFAULT_OUT_NAME)
            self.status = tk.StringVar(value="准备中…")
            self._filter = tk.StringVar()

            top = ttk.Frame(self, padding=8)
            top.pack(fill="x")
            ttk.Button(top, text="重新扫描", command=self._rescan).pack(side="left")
            ttk.Checkbutton(top, text="含未知版本 (--include-unknown)",
                            variable=self.include_unknown,
                            command=self._rescan).pack(side="left", padx=10)
            ttk.Label(top, textvariable=self.status, foreground="#555").pack(side="left")

            filt = ttk.Frame(self, padding=(8, 0, 8, 6))
            filt.pack(fill="x")
            ttk.Label(filt, text="筛选").pack(side="left")
            entry = ttk.Entry(filt, textvariable=self._filter, width=40)
            entry.pack(side="left", padx=6)
            entry.bind("<KeyRelease>", lambda _e: self._populate())
            ttk.Button(filt, text="清除", width=6,
                       command=lambda: (self._filter.set(""), self._populate())).pack(side="left")
            ttk.Label(filt, text="(按名称 / 包 ID 过滤)", foreground="#888").pack(side="left", padx=6)

            mid = ttk.Frame(self, padding=(8, 0))
            mid.pack(fill="both", expand=True)

            cols = ("name", "cur", "avail", "src", "id")
            self.tree = ttk.Treeview(mid, columns=cols, show="tree headings", selectmode="extended")
            self.tree.heading("#0", text="✔")
            self.tree.column("#0", width=34, stretch=False, anchor="center")
            headers = {"name": "名称", "cur": "当前版本", "avail": "可用版本",
                       "src": "源", "id": "包 ID"}
            for c in cols:
                self.tree.heading(c, text=headers[c],
                                  command=lambda col=c: self._set_sort(col))
            widths = {"name": 300, "cur": 120, "avail": 120, "src": 80, "id": 240}
            for c in cols:
                self.tree.column(c, width=widths[c], stretch=(c in ("name", "id")), anchor="w")
            vsb = ttk.Scrollbar(mid, orient="vertical", command=self.tree.yview)
            self.tree.configure(yscrollcommand=vsb.set)
            self.tree.pack(side="left", fill="both", expand=True)
            vsb.pack(side="left", fill="y")
            self.tree.bind("<Button-1>", self._on_click)
            self.tree.bind("<space>", self._on_space)

            selbar = ttk.Frame(self, padding=8)
            selbar.pack(fill="x")
            ttk.Button(selbar, text="全选", command=lambda: self._select_all(True)).pack(side="left")
            ttk.Button(selbar, text="全不选", command=lambda: self._select_all(False)).pack(side="left", padx=4)
            ttk.Button(selbar, text="反选", command=self._invert).pack(side="left", padx=4)
            self.sel_count = ttk.Label(selbar, text="已选 0 个")
            self.sel_count.pack(side="left", padx=14)

            opt = ttk.LabelFrame(self, text="生成选项", padding=10)
            opt.pack(fill="x", padx=8, pady=(0, 8))
            ttk.Radiobutton(opt, text="静默（自动接受协议，无提示）", variable=self.mode,
                            value="silent").pack(anchor="w")
            ttk.Radiobutton(opt, text="交互（可能有 EULA / 重启提示）", variable=self.mode,
                            value="interactive").pack(anchor="w")
            row = ttk.Frame(opt)
            row.pack(fill="x", pady=(8, 0))
            ttk.Label(row, text="输出文件名：").pack(side="left")
            ttk.Entry(row, textvariable=self.out_path, width=40).pack(side="left")
            ttk.Label(row, text="（相对项目根，仅限 .bat）", foreground="#888").pack(side="left", padx=8)
            btns = ttk.Frame(opt)
            btns.pack(fill="x", pady=(10, 0))
            ttk.Button(btns, text="预览脚本", command=self._preview).pack(side="left")
            ttk.Button(btns, text="生成 UpOfWinget.bat", command=self._generate).pack(side="left", padx=8)
            ttk.Button(btns, text="打开生成位置", command=self._open_folder).pack(side="left")
            ttk.Label(btns, text="仅生成脚本，不执行安装。", foreground="#888").pack(side="left", padx=8)

        # --- view helpers
        def _rows_to_show(self) -> list[int]:
            f = self._filter.get().strip().lower()
            idxs = [i for i, u in enumerate(self.upgrades)
                    if not f or f in u.name.lower() or f in u.package_id.lower()]
            if self._sort_col:
                idxs.sort(key=lambda i: _sort_field(self._sort_col, self.upgrades[i]),
                          reverse=self._sort_rev)
            return idxs

        def _set_sort(self, col: str) -> None:
            if self._sort_col == col:
                self._sort_rev = not self._sort_rev
            else:
                self._sort_col, self._sort_rev = col, False
            for c in ("name", "cur", "avail", "src", "id"):
                arrow = ""
                if c == self._sort_col:
                    arrow = " ↑" if not self._sort_rev else " ↓"
                base = {"name": "名称", "cur": "当前版本", "avail": "可用版本",
                        "src": "源", "id": "包 ID"}[c]
                self.tree.heading(c, text=base + arrow)
            self._populate()

        def _populate(self) -> None:
            self.tree.delete(*self.tree.get_children())
            for i in self._rows_to_show():
                u = self.upgrades[i]
                mark = TICK if i in self.checked else BOX
                self.tree.insert("", "end", iid=str(i), text=mark,
                                 values=(u.name, u.current, u.available, u.source, u.package_id))
            self._refresh()

        def _is_checked(self, iid: str) -> bool:
            return int(iid) in self.checked

        def _set_checked(self, iid: str, on: bool) -> None:
            idx = int(iid)
            if on:
                self.checked.add(idx)
            else:
                self.checked.discard(idx)
            self.tree.item(iid, text=TICK if on else BOX)

        def _on_click(self, event) -> str | None:
            if self.tree.identify("region", event.x, event.y) != "tree":
                return None
            iid = self.tree.identify_row(event.y)
            if iid:
                self._set_checked(iid, not self._is_checked(iid))
                self._refresh()
            return None

        def _on_space(self, _event) -> str | None:
            for iid in self.tree.selection():
                self._set_checked(iid, not self._is_checked(iid))
            self._refresh()
            return None

        def _select_all(self, on: bool) -> None:
            self.checked = set(self._rows_to_show()) if on else set()
            self._populate()

        def _invert(self) -> None:
            shown = self._rows_to_show()
            self.checked ^= set(shown)
            self._populate()

        def _refresh(self) -> None:
            self.sel_count.configure(text=f"已选 {len(self.checked)} 个")

        # --- actions
        def _rescan(self) -> None:
            if self._busy:
                return
            self._busy = True
            self.status.set("扫描中…（winget 查询源需要几秒）")
            unknown = bool(self.include_unknown.get())

            def worker():
                try:
                    version, ups = scan_records(include_unknown=unknown)
                    self.after(0, lambda: self._scan_done(version, ups, None))
                except Exception as exc:  # noqa: BLE001 - surface to UI
                    self.after(0, lambda e=exc: self._scan_done(None, None, e))

            threading.Thread(target=worker, daemon=True).start()

        def _scan_done(self, version, ups, err) -> None:
            self._busy = False
            if err is not None:
                self.status.set(f"扫描失败：{err}")
                return
            self.upgrades = ups or []
            self.checked = set()
            self._populate()
            self.status.set(f"winget {version}｜发现 {len(self.upgrades)} 个可升级包")

        def _selected(self) -> list[wu.Upgrade]:
            return order_selection(self.upgrades, self.checked)

        def _preview(self) -> None:
            try:
                content = render_content(self._selected(), mode=self.mode.get())
            except ValueError as exc:
                messagebox.showwarning("无法预览", str(exc))
                return
            win = tk.Toplevel(self)
            win.title("脚本预览（未写入）")
            win.geometry("720x520")
            txt = ScrolledText(win, wrap="none", font=("Consolas", 10))
            txt.insert("1.0", content.replace("\r\n", "\n"))
            txt.configure(state="disabled")
            txt.pack(fill="both", expand=True)

        def _generate(self) -> None:
            chosen = self._selected()
            if not chosen:
                messagebox.showwarning("未选择", "请先勾选至少一个软件。")
                return
            try:
                out = generate_bat(chosen, mode=self.mode.get(), out_raw=self.out_path.get())
            except ValueError as exc:
                messagebox.showerror("生成失败", str(exc))
                return
            msg = f"已生成 {len(chosen)} 条升级命令：\n{out}"
            if messagebox.askyesno("完成", msg + "\n\n现在打开所在文件夹吗？"):
                self._open_folder()

        def _open_folder(self) -> None:
            try:
                target = safe_out_path(self.out_path.get())
            except ValueError:
                return
            folder = target.parent if target.parent.exists() else PROJECT_ROOT
            if sys.platform == "win32":
                import os
                os.startfile(str(folder))  # desktop convenience (Windows only)
            else:
                import subprocess
                subprocess.Popen(["xdg-open", str(folder)])

    App().mainloop()
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="winget_gui", description="winget 升级脚本生成器（桌面版）")
    p.add_argument("--check", action="store_true",
                   help="无界面自检：扫描并打印可升级数量，不打开窗口。")
    args = p.parse_args(argv)
    if args.check:
        version, ups = scan_records(include_unknown=False)
        print(f"[check] winget {version} -> {len(ups)} upgradable")
        print(f"[check] pythonw: {PROJECT_ROOT / '.venv' / 'Scripts' / 'pythonw.exe'}")
        return 0
    return run()


if __name__ == "__main__":
    raise SystemExit(main())
