"""Resilient Client-Enriched Populate-on-Miss client for AMDataWrap's Shared Cache Worker.

Key design guarantees:
- Strictly optional & non-blocking: 1.5s timeout, silent fallback to direct APIs / 100% local mode.
- Local circuit breaker: trips after 3 consecutive network errors or HTTP 429/503/507/1027,
  pausing remote requests for 5 minutes before retrying.
- Deterministic normalized keys (NFKD, stripped diacritics, lowercase, SHA-256).
- Client-side Pillow WebP 600x600 (quality=82) compression before PUT.
- User privacy toggle persisted in `<data_dir>/shared_cache_config.json`.
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import re
import time
import unicodedata
from pathlib import Path
from typing import Any

import httpx

from .config import settings

_TRIP_STATUS_CODES = frozenset({429, 503, 507, 1027})
_REISSUE_RE = re.compile(
    r"\b(deluxe|remaster(ed)?|expanded|anniversary|edition|bonus\s+track(s)?|special|collector'?s?)\b",
    re.IGNORECASE,
)
_NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")


def normalize_cache_text(value: str | None) -> str:
    """Normalize text deterministically: Unicode NFKD, strip diacritics, lowercase, strip reissue tags."""
    if not value:
        return ""
    decomposed = unicodedata.normalize("NFKD", value)
    ascii_only = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    cleaned = _REISSUE_RE.sub(" ", ascii_only.lower())
    return _NON_ALNUM_RE.sub(" ", cleaned).strip()


def sha256_artist_album(artist: str | None, album: str | None) -> str:
    norm_a = normalize_cache_text(artist)
    norm_b = normalize_cache_text(album)
    return hashlib.sha256(f"{norm_a}||{norm_b}".encode("utf-8")).hexdigest()


def cover_key_mbid(release_group_mbid: str) -> str:
    safe = re.sub(r"[^a-z0-9-]", "", release_group_mbid.lower())
    return f"mbid/{safe}.webp"


def cover_key_norm(artist: str | None, album: str | None) -> str:
    return f"norm/{sha256_artist_album(artist, album)}.webp"


def meta_key_norm(artist: str | None, album: str | None) -> str:
    return f"norm/{sha256_artist_album(artist, album)}.json"


def track_key_isrc(isrc: str) -> str:
    safe = re.sub(r"[^a-z0-9]", "", isrc.lower())
    return f"isrc/{safe}.json"


def encode_cover_webp(raw_bytes: bytes, max_dim: int = 600, quality: int = 82) -> bytes | None:
    """Convert raw image bytes into a 600x600 WebP (<= 250 KB) suitable for R2 & Three.js."""
    try:
        from PIL import Image

        with Image.open(io.BytesIO(raw_bytes)) as im:
            if im.mode not in ("RGB", "RGBA"):
                im = im.convert("RGB")
            if im.width > max_dim or im.height > max_dim:
                im.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
            out = io.BytesIO()
            im.save(out, format="WEBP", quality=quality, method=4)
            data = out.getvalue()
            if len(data) <= 250 * 1024 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
                return data
    except Exception:
        return None
    return None


class SharedCacheClient:
    """Resilient HTTP client for Cloudflare Worker Read-Through / Populate-on-Miss."""

    def __init__(
        self,
        *,
        timeout_sec: float = 1.5,
        max_consecutive_errors: int = 3,
        cooldown_sec: float = 300.0,
    ):
        self.timeout_sec = timeout_sec
        self.max_consecutive_errors = max_consecutive_errors
        self.cooldown_sec = cooldown_sec
        self._consecutive_errors = 0
        self._circuit_open_until = 0.0
        self._read_only_until = 0.0

        self.enabled: bool = os.environ.get("AMDW_SHARED_CACHE_ENABLED", "0").strip() in ("1", "true", "yes")
        self.worker_url: str = os.environ.get("AMDW_SHARED_CACHE_URL", "").strip().rstrip("/")
        self.token: str = os.environ.get("AMDW_SHARED_CACHE_TOKEN", "").strip()
        self._load_persisted_config()

    @property
    def _config_path(self) -> Path:
        return settings.db_path.parent / "shared_cache_config.json"

    def _load_persisted_config(self) -> None:
        try:
            if self._config_path.is_file():
                data = json.loads(self._config_path.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    if "enabled" in data:
                        self.enabled = bool(data["enabled"])
                    if "worker_url" in data and isinstance(data["worker_url"], str):
                        self.worker_url = data["worker_url"].strip().rstrip("/")
                    if "token" in data and isinstance(data["token"], str):
                        self.token = data["token"].strip()
        except Exception:
            pass

    def configure(self, *, enabled: bool, worker_url: str | None = None, token: str | None = None) -> dict[str, Any]:
        self.enabled = bool(enabled)
        if worker_url is not None:
            self.worker_url = worker_url.strip().rstrip("/")
        if token is not None:
            self.token = token.strip()
        # Reset circuit breaker on explicit reconfiguration
        self._consecutive_errors = 0
        self._circuit_open_until = 0.0
        self._read_only_until = 0.0
        try:
            self._config_path.parent.mkdir(parents=True, exist_ok=True)
            self._config_path.write_text(
                json.dumps(
                    {
                        "enabled": self.enabled,
                        "worker_url": self.worker_url,
                        "token": self.token,
                    },
                    indent=2,
                ),
                encoding="utf-8",
            )
        except OSError:
            pass
        return self.get_status()

    def get_status(self) -> dict[str, Any]:
        now = time.monotonic()
        return {
            "enabled": self.enabled,
            "configured": bool(self.worker_url),
            "worker_url": self.worker_url,
            "has_token": bool(self.token),
            "circuit_open": now < self._circuit_open_until,
            "read_only": now < self._read_only_until,
        }

    def is_available(self) -> bool:
        if not self.enabled or not self.worker_url:
            return False
        return time.monotonic() >= self._circuit_open_until

    def _headers(self, content_type: str | None = None) -> dict[str, str]:
        h = {"User-Agent": f"AMDataWrap/{settings.app_version}"}
        if self.token:
            h["X-AMDW-Token"] = self.token
        if content_type:
            h["Content-Type"] = content_type
        return h

    def _record_success(self) -> None:
        self._consecutive_errors = 0

    def _record_failure(self, status_code: int | None = None) -> None:
        now = time.monotonic()
        if status_code == 507:
            # Free-tier cap reached: stop writes but keep reads working
            self._read_only_until = now + self.cooldown_sec
            return
        if status_code in _TRIP_STATUS_CODES:
            self._circuit_open_until = now + self.cooldown_sec
            self._consecutive_errors = self.max_consecutive_errors
            return
        self._consecutive_errors += 1
        if self._consecutive_errors >= self.max_consecutive_errors:
            self._circuit_open_until = now + self.cooldown_sec

    async def get_json(self, asset_type: str, key: str) -> dict[str, Any] | None:
        if not self.is_available():
            return None
        url = f"{self.worker_url}/v1/asset/{asset_type}/{key}"
        try:
            async with httpx.AsyncClient(timeout=self.timeout_sec) as client:
                resp = await client.get(url, headers=self._headers())
            if resp.status_code == 200:
                self._record_success()
                data = resp.json()
                return data if isinstance(data, dict) else None
            if resp.status_code == 404:
                self._record_success()
                return None
            self._record_failure(resp.status_code)
            return None
        except Exception:
            self._record_failure()
            return None

    async def put_json(self, asset_type: str, key: str, payload: dict[str, Any]) -> bool:
        if not self.is_available() or time.monotonic() < self._read_only_until:
            return False
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        if len(raw) > 50 * 1024:
            return False
        url = f"{self.worker_url}/v1/asset/{asset_type}/{key}"
        try:
            async with httpx.AsyncClient(timeout=self.timeout_sec) as client:
                resp = await client.put(url, content=raw, headers=self._headers("application/json"))
            if resp.status_code in (200, 201, 409):
                self._record_success()
                return True
            self._record_failure(resp.status_code)
            return False
        except Exception:
            self._record_failure()
            return False

    async def get_cover(self, key: str) -> bytes | None:
        if not self.is_available():
            return None
        url = f"{self.worker_url}/v1/asset/covers/{key}"
        try:
            async with httpx.AsyncClient(timeout=self.timeout_sec) as client:
                resp = await client.get(url, headers=self._headers())
            if resp.status_code == 200 and resp.content:
                self._record_success()
                return resp.content
            if resp.status_code == 404:
                self._record_success()
                return None
            self._record_failure(resp.status_code)
            return None
        except Exception:
            self._record_failure()
            return None

    async def put_cover(self, key: str, raw_image_bytes: bytes) -> bool:
        if not self.is_available() or time.monotonic() < self._read_only_until:
            return False
        webp = encode_cover_webp(raw_image_bytes)
        if not webp:
            return False
        url = f"{self.worker_url}/v1/asset/covers/{key}"
        try:
            async with httpx.AsyncClient(timeout=self.timeout_sec) as client:
                resp = await client.put(url, content=webp, headers=self._headers("image/webp"))
            if resp.status_code in (200, 201, 409):
                self._record_success()
                return True
            self._record_failure(resp.status_code)
            return False
        except Exception:
            self._record_failure()
            return False


shared_cache_client = SharedCacheClient()
