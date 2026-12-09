r"""Local web UI over the winget upgrade tool.

A browser cannot invoke the local `winget` CLI, so this is a thin, **localhost-only**
backend (Python standard-library http.server) that reuses src/winget_upgrade.py.

Endpoints
  GET  /                       -> the page (web/index.html)
  GET  /api/meta               -> upgrade modes + default output name
  GET  /api/packages?include_unknown=0|1 -> scan + parsed package JSON
  POST /api/generate           -> build + write UpOfWinget.bat for chosen packages
  GET  /api/download?relpath=.. -> stream a generated .bat back to the browser

Safety
  * Binds to 127.0.0.1 only.
  * Every written/downloaded path is confined to the project root (AGENTS.md §1).
  * Generate only WRITES a .bat; it never runs winget installs. You run UpOfWinget.bat
    yourself.

Run:  .venv\Scripts\python src\winget_web.py [--port 8760] [--open]
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))
import winget_upgrade as wu  # noqa: E402

PROJECT_ROOT = wu.PROJECT_ROOT.resolve()
WEB_DIR = PROJECT_ROOT / "web"
INDEX_HTML = WEB_DIR / "index.html"
STANDALONE_TEMPLATE = WEB_DIR / "standalone_template.html"
STANDALONE_DEFAULT = WEB_DIR / "winget_upgrade_standalone.html"
DEFAULT_OUT_NAME = "UpOfWinget.bat"


# --- path confinement ---------------------------------------------------------
def safe_out_path(raw: str | None) -> Path:
    """Resolve a user-supplied output path, forcing it to stay under the project
    root and carry a .bat extension. Returns an absolute Path (not yet created)."""
    name = (raw or "").strip() or DEFAULT_OUT_NAME
    candidate = Path(name)
    if not candidate.is_absolute():
        candidate = PROJECT_ROOT / candidate
    resolved = candidate.resolve()
    if resolved != PROJECT_ROOT and PROJECT_ROOT not in resolved.parents:
        raise ValueError("output path must stay inside the project directory")
    if resolved.suffix.lower() != ".bat":
        resolved = resolved.with_suffix(".bat")
    return resolved


def safe_existing_bat(relpath: str) -> Path:
    """Resolve a relative download path to an existing .bat inside the project."""
    resolved = (PROJECT_ROOT / relpath).resolve()
    if PROJECT_ROOT not in resolved.parents:
        raise ValueError("download path must stay inside the project directory")
    if resolved.suffix.lower() != ".bat" or not resolved.is_file():
        raise ValueError("not a generated .bat inside the project")
    return resolved


# --- data ---------------------------------------------------------------------
def scan_packages(*, include_unknown: bool) -> list[dict]:
    text = wu.capture_upgrade(include_unknown=include_unknown)
    return [
        {
            "name": u.name,
            "id": u.package_id,
            "current": u.current,
            "available": u.available,
            "source": u.source,
        }
        for u in wu.parse_upgrades(text)
    ]


def build_bat_for(packages: list[dict], *, mode: str, raw_out: str | None) -> Path:
    """Render and write a .bat from client-selected {id,name,...} records.

    Reuses winget_upgrade.render_bat; package IDs are validated (must contain '.').
    """
    wu.validate_mode(mode)
    ups: list[wu.Upgrade] = []
    for p in packages:
        pid = str(p.get("id", "")).strip()
        if "." not in pid:
            continue
        name = str(p.get("name", pid) or pid).strip()
        ups.append(
            wu.Upgrade(
                name=name,
                package_id=pid,
                current=str(p.get("current", "?")),
                available=str(p.get("available", "?")),
                source=str(p.get("source", "winget")),
            )
        )
    if not ups:
        raise ValueError("no valid packages selected")
    content = wu.render_bat(ups, mode=mode)
    out = safe_out_path(raw_out)
    return wu.write_bat(content, out)


# --- standalone (offline, single-file) export --------------------------------
def build_standalone_data(packages: list[dict], *, winget: str, generated: str) -> dict:
    """Assemble the JSON payload embedded in the standalone page.

    Reuses the canonical pieces from winget_upgrade (header/footer templates,
    per-mode command, per-package call line) so the offline download is identical
    to what the CLI / server produce.
    """
    modes = {
        mode: {"name": mode, "label": wu._MODE_LABEL[mode], "cmd": wu._UPGRADE_CMDS[mode]}
        for mode in wu.valid_modes()
    }
    rows = []
    for p in packages:
        pid = str(p.get("id", "")).strip()
        if "." not in pid:
            continue
        u = wu.Upgrade(
            name=str(p.get("name", pid) or pid),
            package_id=pid,
            current=str(p.get("current", "?")),
            available=str(p.get("available", "?")),
            source=str(p.get("source", "winget")),
        )
        rows.append({
            "id": pid, "name": u.name, "current": u.current,
            "available": u.available, "source": u.source,
            "call": wu.render_call_line(u),
        })
    return {
        "generated": generated,
        "winget": winget,
        "default_out": DEFAULT_OUT_NAME,
        "modes": modes,
        "header": wu.BAT_TEMPLATE_HEADER,
        "footer": wu.BAT_TEMPLATE_FOOTER,
        "packages": rows,
    }


def render_standalone_html(packages: list[dict], *, winget: str = "unknown",
                           generated: str | None = None) -> str:
    """Return a fully self-contained HTML string with the package snapshot baked in."""
    generated = generated or datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    data = json.dumps(build_standalone_data(packages, winget=winget, generated=generated),
                      ensure_ascii=False)
    # Prevent an embedded `</script>` from a value from closing the JSON block early.
    data = data.replace("</", "<\\/")
    template = STANDALONE_TEMPLATE.read_text(encoding="utf-8")
    if "__DATA_JSON__" not in template:
        raise ValueError("standalone_template.html is missing the __DATA_JSON__ token")
    return template.replace("__DATA_JSON__", data)


def export_standalone(out_path: str | None = None, *, include_unknown: bool = True) -> Path:
    """Scan winget and write a standalone single-file .html into the project (web/)."""
    packages = scan_packages(include_unknown=include_unknown)
    try:
        winget = wu.winget_version()
    except wu.WingetError:
        winget = "unknown"
    html = render_standalone_html(packages, winget=winget)
    target = Path(out_path) if out_path else STANDALONE_DEFAULT
    if not target.is_absolute():
        target = PROJECT_ROOT / target
    target = target.resolve()
    if PROJECT_ROOT not in target.parents and target != PROJECT_ROOT:
        raise ValueError("standalone output must stay inside the project directory")
    if target.suffix.lower() != ".html":
        target = target.with_suffix(".html")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(html, encoding="utf-8", newline="\n")
    return target


# --- HTTP handler -------------------------------------------------------------
class Handler(BaseHTTPRequestHandler):
    server_version = "WingetUpgradeUI/1.0"

    def log_message(self, fmt, *args):  # quiet
        pass

    def _json(self, code: int, obj: dict) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self._send(code, body, "application/json; charset=utf-8")

    def _send(self, code: int, data: bytes, ctype: str, extra: dict | None = None) -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        route = parsed.path
        q = parse_qs(parsed.query)
        if route in ("/", "/index.html"):
            try:
                self._send(200, INDEX_HTML.read_bytes(), "text/html; charset=utf-8")
            except OSError as exc:
                self._json(500, {"ok": False, "error": f"missing web/index.html: {exc}"})
        elif route == "/api/meta":
            self._json(200, {"ok": True, "modes": wu.valid_modes(),
                             "default_out": DEFAULT_OUT_NAME})
        elif route == "/api/packages":
            unknown = q.get("include_unknown", ["0"])[0] in ("1", "true", "on")
            try:
                pkgs = scan_packages(include_unknown=unknown)
                self._json(200, {"ok": True, "winget": wu.winget_version(),
                                 "packages": pkgs})
            except wu.WingetError as exc:
                self._json(200, {"ok": False, "error": str(exc)})
        elif route == "/api/download":
            rel = q.get("relpath", [""])[0]
            try:
                path = safe_existing_bat(rel)
                self._send(
                    200, path.read_bytes(), "application/octet-stream",
                    {"Content-Disposition": f'attachment; filename="{path.name}"'},
                )
            except ValueError as exc:
                self._json(400, {"ok": False, "error": str(exc)})
        else:
            self._json(404, {"ok": False, "error": "not found"})

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        if parsed.path != "/api/generate":
            self._json(404, {"ok": False, "error": "not found"})
            return
        length = int(self.headers.get("Content-Length", "0") or "0")
        try:
            payload = json.loads(self.rfile.read(length) or b"{}")
        except (ValueError, json.JSONDecodeError):
            self._json(400, {"ok": False, "error": "invalid JSON body"})
            return
        mode = str(payload.get("mode", "silent"))
        raw_out = payload.get("out")
        packages = payload.get("packages") or []
        try:
            out = build_bat_for(packages, mode=mode, raw_out=raw_out)
        except (ValueError, wu.WingetError) as exc:
            self._json(200, {"ok": False, "error": str(exc)})
            return
        rel = out.relative_to(PROJECT_ROOT).as_posix()
        self._json(200, {
            "ok": True,
            "count": len([p for p in packages if "." in str(p.get("id", ""))]),
            "path": str(out),
            "relpath": rel,
            "download": f"/api/download?relpath={rel}",
        })


def make_server(host: str, port: int) -> ThreadingHTTPServer:
    httpd = ThreadingHTTPServer((host, port), Handler)
    return httpd


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="winget_web",
                                description="Local web UI for the winget upgrade tool.")
    p.add_argument("--host", default="127.0.0.1", help="Bind host (default 127.0.0.1).")
    p.add_argument("--port", type=int, default=8760, help="Bind port (0 = auto-pick).")
    p.add_argument("--open", action="store_true", dest="open_browser",
                   help="Open the page in the default browser once the server is up.")
    args = p.parse_args(argv)

    if args.host not in ("127.0.0.1", "localhost", "::1"):
        print("[x] refuse to bind to a non-localhost host for safety; "
              "use 127.0.0.1", file=sys.stderr)
        return 2

    try:
        httpd = make_server(args.host, args.port)
    except OSError as exc:
        print(f"[x] cannot bind {args.host}:{args.port}: {exc}", file=sys.stderr)
        return 1

    actual_host, actual_port = httpd.server_address[0], httpd.server_address[1]
    url = f"http://{actual_host}:{actual_port}/"
    print(f"[i] winget upgrade UI running at {url}")
    print("[i] Ctrl+C to stop. Generate only writes UpOfWinget.bat; it never installs.")
    if args.open_browser:
        try:
            import webbrowser
            webbrowser.open(url)
        except Exception:  # noqa: BLE001 - opening a browser is best-effort
            pass
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n[i] stopped.")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
