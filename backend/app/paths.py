"""OS-native path resolution for AMDataWrap (dev mode vs PyInstaller frozen bundle).

In development mode (`not is_frozen()`), paths default to `<repo>/data` and `<repo>/frontend-v4.1/dist`
so existing tests and local dev workflows remain unchanged.

In frozen/packaged mode (`sys.frozen` is True), persistent user data and caches are stored in
standard OS user directories outside the executable folder so they survive updates:
- Windows: %LOCALAPPDATA%\\AMDataWrap  and  %LOCALAPPDATA%\\AMDataWrap\\Cache
- macOS:   ~/Library/Application Support/AMDataWrap  and  ~/Library/Caches/AMDataWrap
- Linux:   $XDG_DATA_HOME/amdatawrap (~/.local/share/amdatawrap)
           $XDG_CACHE_HOME/amdatawrap (~/.cache/amdatawrap)
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

APP_NAME = "AMDataWrap"
APP_SLUG = "amdatawrap"


def is_frozen() -> bool:
    """Return True when running inside a PyInstaller bundle."""
    return bool(getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"))


def get_bundle_root() -> Path:
    """Return the root directory for bundled read-only assets."""
    if is_frozen():
        return Path(getattr(sys, "_MEIPASS")).resolve()
    return Path(__file__).resolve().parents[2]


def get_default_data_dir() -> Path:
    """Return the default persistent data directory for SQLite & Parquet."""
    if not is_frozen():
        return get_bundle_root() / "data"

    if sys.platform == "win32":
        base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
        if base:
            return Path(base) / APP_NAME
        return Path.home() / "AppData" / "Local" / APP_NAME

    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / APP_NAME

    xdg_data = os.environ.get("XDG_DATA_HOME", "").strip()
    if xdg_data:
        return Path(xdg_data).expanduser() / APP_SLUG
    return Path.home() / ".local" / "share" / APP_SLUG


def get_default_cache_dir() -> Path:
    """Return the default cache directory for artwork_cache/."""
    if not is_frozen():
        return get_default_data_dir() / "artwork_cache"

    if sys.platform == "win32":
        base = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
        if base:
            return Path(base) / APP_NAME / "Cache" / "artwork_cache"
        return Path.home() / "AppData" / "Local" / APP_NAME / "Cache" / "artwork_cache"

    if sys.platform == "darwin":
        return Path.home() / "Library" / "Caches" / APP_NAME / "artwork_cache"

    xdg_cache = os.environ.get("XDG_CACHE_HOME", "").strip()
    if xdg_cache:
        return Path(xdg_cache).expanduser() / APP_SLUG / "artwork_cache"
    return Path.home() / ".cache" / APP_SLUG / "artwork_cache"


def get_frontend_dist_dir() -> Path:
    """Return the path to the built Vite frontend (`frontend-v4.1/dist`)."""
    override = os.environ.get("AMDW_FRONTEND_DIST_DIR", "").strip()
    if override:
        return Path(override).expanduser().resolve()
    return get_bundle_root() / "frontend-v4.1" / "dist"
