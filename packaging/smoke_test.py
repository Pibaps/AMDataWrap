"""Automated smoke-test for a compiled AMDataWrap standalone binary.

Usage:
    python packaging/smoke_test.py dist/AMDataWrap/AMDataWrap
"""

from __future__ import annotations

import json
import os
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def main() -> int:
    if len(sys.argv) < 2:
        print("Usage: python packaging/smoke_test.py <path-to-binary>", file=sys.stderr)
        return 2

    binary = Path(sys.argv[1]).resolve()
    if not binary.exists():
        print(f"Binary not found: {binary}", file=sys.stderr)
        return 2

    port = _free_port()
    with tempfile.TemporaryDirectory(prefix="amdw-smoke-") as tmp_dir:
        env = os.environ.copy()
        env["AMDW_DB_PATH"] = str(Path(tmp_dir) / "smoke.sqlite")
        env["AMDW_PARQUET_PATH"] = str(Path(tmp_dir) / "smoke.parquet")
        env["AMDW_ARTWORK_CACHE_DIR"] = str(Path(tmp_dir) / "artwork_cache")

        proc = subprocess.Popen(
            [str(binary), "--port", str(port), "--no-browser", "--no-tray"],
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        try:
            health_url = f"http://127.0.0.1:{port}/api/health"
            deadline = time.monotonic() + 30.0
            ok = False
            while time.monotonic() < deadline:
                if proc.poll() is not None:
                    out, err = proc.communicate(timeout=2)
                    print(f"Binary exited early ({proc.returncode}):\n{out.decode(errors='ignore')}\n{err.decode(errors='ignore')}", file=sys.stderr)
                    return 1
                try:
                    with urllib.request.urlopen(health_url, timeout=2.0) as resp:
                        if resp.status == 200:
                            payload = json.loads(resp.read().decode("utf-8"))
                            assert payload.get("status") == "ok", f"Unexpected health payload: {payload}"
                            ok = True
                            break
                except Exception:
                    time.sleep(0.3)

            if not ok:
                print("Timed out waiting for /api/health", file=sys.stderr)
                return 1

            # Verify SPA index.html is served at /
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=5.0) as resp:
                body = resp.read().decode("utf-8", errors="ignore")
                assert resp.status == 200 and "<html" in body.lower(), "Frontend index.html not served at /"

            print(f"Smoke test PASSED on port {port} ({binary.name})")
            return 0
        finally:
            if proc.poll() is None:
                if sys.platform == "win32":
                    proc.terminate()
                else:
                    proc.send_signal(signal.SIGTERM)
                try:
                    proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=5)


if __name__ == "__main__":
    raise SystemExit(main())
