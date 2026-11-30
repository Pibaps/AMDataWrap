"""Tests for Phase 1 (OS paths & /api/version) and Phase 2 (SharedCacheClient)."""

from __future__ import annotations

import io
from PIL import Image

from backend.app.paths import get_default_cache_dir, get_default_data_dir, is_frozen
from backend.app.shared_cache import (
    SharedCacheClient,
    cover_key_mbid,
    cover_key_norm,
    encode_cover_webp,
    meta_key_norm,
    normalize_cache_text,
    track_key_isrc,
)


def test_deterministic_cache_keys():
    assert normalize_cache_text("Daft Punk — Discovery (Deluxe Remastered Edition)") == "daft punk discovery"
    assert cover_key_norm("Daft Punk", "Discovery") == cover_key_norm("daft punk", "Discovery (Remastered)")
    assert meta_key_norm("Édith Piaf", "La Vie En Rose") == meta_key_norm("Edith Piaf", "la vie en rose")
    assert cover_key_mbid("ABC-123-DEF") == "mbid/abc-123-def.webp"
    assert track_key_isrc("FR-Z03-01-00010") == "isrc/frz030100010.json"


def test_encode_cover_webp_resizes_and_validates_magic():
    img = Image.new("RGB", (1200, 1200), color=(250, 45, 72))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    webp_bytes = encode_cover_webp(buf.getvalue(), max_dim=600, quality=82)
    assert webp_bytes is not None
    assert webp_bytes[:4] == b"RIFF" and webp_bytes[8:12] == b"WEBP"
    with Image.open(io.BytesIO(webp_bytes)) as out:
        assert out.width <= 600 and out.height <= 600


def test_shared_cache_circuit_breaker():
    client = SharedCacheClient(max_consecutive_errors=3, cooldown_sec=60.0)
    client.enabled = True
    client.worker_url = "https://example.workers.dev"
    assert client.is_available() is True

    # 507 enters read-only mode without closing reads
    client._record_failure(507)
    assert client.is_available() is True
    assert client.get_status()["read_only"] is True

    # 3 consecutive network errors trip the circuit breaker
    client._record_failure()
    client._record_failure()
    assert client.is_available() is True
    client._record_failure()
    assert client.is_available() is False
    assert client.get_status()["circuit_open"] is True


def test_dev_mode_paths():
    assert is_frozen() is False
    assert get_default_data_dir().name == "data"
    assert get_default_cache_dir().name == "artwork_cache"
