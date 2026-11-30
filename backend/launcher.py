"""Standalone desktop launcher for AMDataWrap (Windows / macOS / Linux).

- Binds to `127.0.0.1:8000` by default (falls back to an ephemeral free OS port if busy)
- Serves both FastAPI backend and built Vite frontend (`frontend-v4.1/dist`)
- Opens `http://localhost:<port>` in the system browser once `/api/health` is ready
  (using `localhost` preserves Secure Context for AudioWorklet & local PWA Service Worker)
- Displays a discreet system tray icon (`pystray`) with "Ouvrir AMDataWrap" & "Quitter"
  (disable with `--no-tray`, e.g. for CI smoke tests or headless environments)
- Handles SIGINT/SIGTERM cleanly so FastAPI lifespan flushes SQLite WAL.
"""

from __future__ import annotations

import argparse
import os
import signal
import socket
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

# Ensure repo root is importable when launched directly as `python backend/launcher.py`
if not getattr(sys, "frozen", False):
    _REPO_ROOT = Path(__file__).resolve().parents[1]
    if str(_REPO_ROOT) not in sys.path:
        sys.path.insert(0, str(_REPO_ROOT))

import uvicorn  # noqa: E402

from backend.app.main import app  # noqa: E402


def _pick_port(preferred: int = 8000, host: str = "127.0.0.1") -> int:
    """Return `preferred` if available, otherwise let the OS assign a free port."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind((host, preferred))
            return preferred
        except OSError:
            pass
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind((host, 0))
        return int(s.getsockname()[1])


def _wait_for_health(port: int, timeout_sec: float = 15.0) -> bool:
    url = f"http://127.0.0.1:{port}/api/health"
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1.0) as resp:
                if resp.status == 200:
                    return True
        except Exception:
            time.sleep(0.15)
    return False


def _create_tray_image():
    """Generate a crisp 64x64 vinyl-disc tray icon using Pillow (no external asset required)."""
    from PIL import Image, ImageDraw

    size = 64
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    # Outer vinyl disc
    draw.ellipse((4, 4, size - 4, size - 4), fill=(18, 18, 22, 255), outline=(250, 45, 72, 255), width=3)
    # Center red label
    draw.ellipse((20, 20, size - 20, size - 20), fill=(250, 45, 72, 255))
    # Spindle hole
    draw.ellipse((29, 29, size - 29, size - 29), fill=(18, 18, 22, 255))
    return img


def main(argv: list[str] | None = None) -> int:
    # In PyInstaller windowed mode (console=False), sys.stdout/sys.stderr are None on Windows/macOS.
    # Redirect to os.devnull so Uvicorn's logging formatter never crashes on `.isatty()`.
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")

    parser = argparse.ArgumentParser(description="AMDataWrap Standalone Launcher")
    parser.add_argument("--port", type=int, default=int(os.environ.get("AMDW_PORT", "8000")))
    parser.add_argument("--host", type=str, default="127.0.0.1")
    parser.add_argument("--no-browser", action="store_true", help="Do not auto-open the system browser")
    parser.add_argument("--no-tray", action="store_true", help="Disable the system tray icon")
    args = parser.parse_args(argv)

    port = _pick_port(args.port, args.host)
    url = f"http://localhost:{port}"

    config = uvicorn.Config(
        app=app,
        host=args.host,
        port=port,
        log_level="warning" if getattr(sys, "frozen", False) else "info",
        log_config=None if getattr(sys, "frozen", False) else uvicorn.config.LOGGING_CONFIG,
        use_colors=False if getattr(sys, "frozen", False) else None,
        access_log=False,
    )
    server = uvicorn.Server(config)

    # Graceful shutdown on SIGINT / SIGTERM
    def _handle_signal(_signum, _frame):
        server.should_exit = True

    signal.signal(signal.SIGINT, _handle_signal)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _handle_signal)

    def _open_browser_when_ready():
        if _wait_for_health(port):
            if not args.no_browser:
                try:
                    webbrowser.open(url)
                except Exception:
                    pass

    threading.Thread(target=_open_browser_when_ready, daemon=True).start()

    if not args.no_tray:
        try:
            import pystray

            server_thread = threading.Thread(target=server.run, daemon=False)
            server_thread.start()

            def _on_open(_icon, _item):
                webbrowser.open(url)

            def _on_quit(icon, _item):
                server.should_exit = True
                icon.stop()

            tray_icon = pystray.Icon(
                "AMDataWrap",
                _create_tray_image(),
                f"AMDataWrap ({url})",
                menu=pystray.Menu(
                    pystray.MenuItem("Ouvrir AMDataWrap", _on_open, default=True),
                    pystray.MenuItem("Quitter", _on_quit),
                ),
            )
            tray_icon.run()
            server.should_exit = True
            server_thread.join(timeout=10.0)
            return 0
        except Exception:
            # Headless Linux or pystray unavailable -> fall back cleanly to foreground server
            pass

    server.run()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
