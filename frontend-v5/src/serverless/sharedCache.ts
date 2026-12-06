/**
 * Browser-native Cloudflare R2 / D1 Shared Cache client.
 * Mirrors backend/app/shared_cache.py:
 * - Read-through GET /v1/asset/{covers|meta|tracks}/{key}
 * - Write-once PUT /v1/asset/{covers|meta|tracks}/{key}
 * - Circuit breaker on HTTP 507 (free-tier cap) or repeated network failures
 * - Optional CORS-safe image proxy via Worker /v1/proxy/image?url=...
 */

import {
  loadSharedCacheConfig,
  saveSharedCacheConfig,
  type SharedCacheConfig,
  type SharedCacheStatus,
} from "./config";

const MAX_WEBP_BYTES = 250 * 1024;
const MAX_JSON_BYTES = 50 * 1024;
const CIRCUIT_OPEN_MS = 60_000;

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const hash = await crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(hash))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  // Deterministic fallback hash for non-HTTPS test environments without SubtleCrypto
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const part2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${part1}${part2}${part1}${part2}`;
}

export class BrowserSharedCacheClient {
  private nativeFetch: typeof fetch;
  private circuitOpenUntil = 0;
  private consecutiveFailures = 0;
  private readOnly = false;
  private blobUrlCache = new Map<string, string>();
  private consecutiveMisses: Record<"tracks" | "meta" | "covers", number> = {
    tracks: 0,
    meta: 0,
    covers: 0,
  };
  private prefixHits: Record<"tracks" | "meta" | "covers", number> = {
    tracks: 0,
    meta: 0,
    covers: 0,
  };
  private emptyPrefixUntil: Record<"tracks" | "meta" | "covers", number> = {
    tracks: 0,
    meta: 0,
    covers: 0,
  };

  constructor(nativeFetch?: typeof fetch) {
    this.nativeFetch = nativeFetch || (typeof window !== "undefined" ? window.fetch.bind(window) : fetch);
  }

  setNativeFetch(fn: typeof fetch): void {
    this.nativeFetch = fn;
  }

  getConfig(): SharedCacheConfig {
    return loadSharedCacheConfig();
  }

  updateConfig(patch: Partial<SharedCacheConfig>): SharedCacheStatus {
    saveSharedCacheConfig(patch);
    this.circuitOpenUntil = 0;
    this.consecutiveFailures = 0;
    this.readOnly = false;
    this.consecutiveMisses = { tracks: 0, meta: 0, covers: 0 };
    this.prefixHits = { tracks: 0, meta: 0, covers: 0 };
    this.emptyPrefixUntil = { tracks: 0, meta: 0, covers: 0 };
    return this.getStatus();
  }

  isPrefixLikelyEmpty(type: "tracks" | "meta" | "covers"): boolean {
    return Date.now() < this.emptyPrefixUntil[type];
  }

  private recordMiss(type: "tracks" | "meta" | "covers"): void {
    this.consecutiveMisses[type] += 1;
    const threshold = this.prefixHits[type] === 0 ? 6 : 20;
    if (this.consecutiveMisses[type] >= threshold) {
      this.emptyPrefixUntil[type] = Date.now() + 10 * 60_000;
    }
  }

  private recordHit(type: "tracks" | "meta" | "covers"): void {
    this.prefixHits[type] += 1;
    this.consecutiveMisses[type] = 0;
    this.emptyPrefixUntil[type] = 0;
  }

  getStatus(): SharedCacheStatus {
    const cfg = this.getConfig();
    const configured = Boolean(cfg.worker_url);
    return {
      enabled: cfg.enabled,
      configured,
      worker_url: cfg.worker_url,
      has_token: Boolean(cfg.token),
      circuit_open: Date.now() < this.circuitOpenUntil,
      read_only: this.readOnly,
    };
  }

  isActive(): boolean {
    const cfg = this.getConfig();
    return cfg.enabled && Boolean(cfg.worker_url) && Date.now() >= this.circuitOpenUntil;
  }

  private headers(extra?: Record<string, string>): HeadersInit {
    const cfg = this.getConfig();
    const h: Record<string, string> = { ...(extra || {}) };
    if (cfg.token) {
      h["X-AMDW-Token"] = cfg.token;
    }
    return h;
  }

  private recordFailure(): void {
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= 3) {
      this.circuitOpenUntil = Date.now() + CIRCUIT_OPEN_MS;
      this.consecutiveFailures = 0;
    }
  }

  private recordSuccess(): void {
    this.consecutiveFailures = 0;
  }

  async trackAssetKey(artist: string, title: string): Promise<string> {
    const norm = `${artist.trim().toLowerCase()}::${title.trim().toLowerCase()}`;
    const hex = await sha256Hex(norm);
    return `${hex.slice(0, 2)}/${hex.slice(0, 32)}.json`;
  }

  async metaAssetKey(albumKey: string): Promise<string> {
    const hex = await sha256Hex(albumKey.trim().toLowerCase());
    return `${hex.slice(0, 2)}/${hex.slice(0, 32)}.json`;
  }

  async coverAssetKey(url: string, size = 400): Promise<string> {
    const hex = await sha256Hex(`${url.trim()}|${size}`);
    return `${hex.slice(0, 2)}/${hex.slice(0, 32)}.webp`;
  }

  async getJson<T = Record<string, unknown>>(type: "meta" | "tracks", key: string): Promise<T | null> {
    if (!this.isActive() || this.isPrefixLikelyEmpty(type)) return null;
    const cfg = this.getConfig();
    try {
      const res = await this.nativeFetch(`${cfg.worker_url}/v1/asset/${type}/${key}`, {
        method: "GET",
        headers: this.headers(),
      });
      if (res.status === 404) {
        this.recordSuccess();
        this.recordMiss(type);
        return null;
      }
      if (!res.ok) {
        if (res.status >= 500) this.recordFailure();
        return null;
      }
      this.recordSuccess();
      this.recordHit(type);
      return (await res.json()) as T;
    } catch {
      this.recordFailure();
      return null;
    }
  }

  async putJson(type: "meta" | "tracks", key: string, payload: Record<string, unknown>): Promise<boolean> {
    if (!this.isActive() || this.readOnly) return false;
    const cfg = this.getConfig();
    try {
      const text = JSON.stringify(payload);
      if (new TextEncoder().encode(text).byteLength > MAX_JSON_BYTES) return false;
      const res = await this.nativeFetch(`${cfg.worker_url}/v1/asset/${type}/${key}`, {
        method: "PUT",
        headers: this.headers({ "Content-Type": "application/json; charset=utf-8" }),
        body: text,
      });
      if (res.status === 507) {
        this.readOnly = true;
        return false;
      }
      if (res.status === 201 || res.status === 409) {
        this.recordSuccess();
        return true;
      }
      if (res.status >= 500) this.recordFailure();
      return false;
    } catch {
      this.recordFailure();
      return false;
    }
  }

  /**
   * Resolves an artwork URL for browser/WebGL use:
   * 1. If Cloudflare R2 Shared Cache is active, tries GET /v1/asset/covers/{key}
   * 2. On miss, fetches via Worker /v1/proxy/image (CORS-safe) and populates R2 as WebP if possible
   * 3. Falls back to direct HTTPS URL
   */
  async resolveArtworkResponse(url: string, size = 400): Promise<Response> {
    const cleanUrl = url.startsWith("http://") ? `https://${url.slice(7)}` : url;
    if (this.isActive()) {
      const cfg = this.getConfig();
      const key = await this.coverAssetKey(cleanUrl, size);
      if (!this.isPrefixLikelyEmpty("covers")) {
        try {
          const hit = await this.nativeFetch(`${cfg.worker_url}/v1/asset/covers/${key}`, {
            method: "GET",
            headers: this.headers(),
          });
          if (hit.ok) {
            this.recordSuccess();
            this.recordHit("covers");
            return hit;
          }
          if (hit.status === 404) {
            this.recordSuccess();
            this.recordMiss("covers");
          }
        } catch {
          this.recordFailure();
        }
      }

      // Miss -> try Worker CORS-safe proxy
      try {
        const proxied = await this.nativeFetch(
          `${cfg.worker_url}/v1/proxy/image?url=${encodeURIComponent(cleanUrl)}`,
          { method: "GET", headers: this.headers() }
        );
        if (proxied.ok) {
          const clone = proxied.clone();
          // Best-effort background populate-on-miss if already WebP and <= 250KB
          if (!this.readOnly) {
            void clone.arrayBuffer().then(async (buf) => {
              if (buf.byteLength > 12 && buf.byteLength <= MAX_WEBP_BYTES) {
                const u8 = new Uint8Array(buf, 0, 12);
                const isWebp =
                  u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 &&
                  u8[8] === 0x57 && u8[9] === 0x45 && u8[10] === 0x42 && u8[11] === 0x50;
                if (isWebp) {
                  await this.nativeFetch(`${cfg.worker_url}/v1/asset/covers/${key}`, {
                    method: "PUT",
                    headers: this.headers({ "Content-Type": "image/webp" }),
                    body: buf,
                  }).catch(() => {});
                }
              }
            });
          }
          return proxied;
        }
      } catch {
        // fall through to direct fetch
      }
    }

    // Direct fetch (iTunes mzstatic.com & Cover Art Archive support CORS)
    return this.nativeFetch(cleanUrl);
  }

  /** Returns a direct URL suitable for <img src> or Three.js TextureLoader in standalone mode. */
  getArtworkDisplayUrl(url: string, _size = 400): string {
    const cleanUrl = url.startsWith("http://") ? `https://${url.slice(7)}` : url;
    const cached = this.blobUrlCache.get(cleanUrl);
    if (cached) return cached;
    if (this.isActive()) {
      const cfg = this.getConfig();
      // If no token is required on proxy, we can use Worker proxy directly; otherwise direct HTTPS
      if (!cfg.token) {
        return `${cfg.worker_url}/v1/proxy/image?url=${encodeURIComponent(cleanUrl)}`;
      }
    }
    return cleanUrl;
  }
}

export const sharedCacheClient = new BrowserSharedCacheClient();
