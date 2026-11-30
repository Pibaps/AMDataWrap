# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller --onedir specification for AMDataWrap (Windows / macOS / Linux).

Build from repo root:
    pyinstaller --clean --noconfirm packaging/amdatawrap.spec
"""

from __future__ import annotations

import sys
from pathlib import Path
from PyInstaller.utils.hooks import collect_data_files, collect_submodules, copy_metadata

REPO_ROOT = Path(SPECPATH).resolve().parent
FRONTEND_DIST = REPO_ROOT / "frontend-v4.1" / "dist"

datas = []
if FRONTEND_DIST.exists():
    datas.append((str(FRONTEND_DIST), "frontend-v4.1/dist"))

for pkg in ("fastapi", "uvicorn", "pydantic", "starlette", "httpx"):
    try:
        datas += copy_metadata(pkg)
    except Exception:
        pass

for pkg in ("pyarrow", "duckdb", "tzdata", "ytmusicapi", "certifi"):
    try:
        datas += collect_data_files(pkg)
    except Exception:
        pass

hiddenimports = [
    # Uvicorn dynamic imports
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.loops.asyncio",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.http.httptools_impl",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.protocols.websockets.websockets_impl",
    "uvicorn.protocols.websockets.wsproto_impl",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "uvicorn.lifespan.off",
    "h11",
    "websockets",
    "aiosqlite",
    "duckdb",
    "pyarrow",
    "pyarrow.parquet",
    "pyarrow.compute",
    "numpy",
    "ruptures",
    "PIL",
    "PIL.Image",
    "PIL.ImageDraw",
    "pystray",
    "segno",
    "openpyxl",
    "ytmusicapi",
    "_strptime",
    "_datetime",
]

for mod in ("backend.app", "pystray", "ytmusicapi"):
    try:
        hiddenimports += collect_submodules(mod)
    except Exception:
        pass

a = Analysis(
    [str(REPO_ROOT / "backend" / "launcher.py")],
    pathex=[str(REPO_ROOT)],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["pytest", "hypothesis", "schemathesis", "tkinter"],
    noarchive=False,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="AMDataWrap",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,  # Disabled to avoid antivirus false positives & DLL corruption
    console=False if sys.platform in ("win32", "darwin") else True,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="AMDataWrap",
)

if sys.platform == "darwin":
    app = BUNDLE(
        coll,
        name="AMDataWrap.app",
        bundle_identifier="com.pibaps.amdatawrap",
        info_plist={
            "CFBundleShortVersionString": "4.5.0",
            "CFBundleVersion": "4.5.0",
            "NSHighResolutionCapable": True,
        },
    )
