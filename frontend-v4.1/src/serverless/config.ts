/**
 * Standalone (100% browser-only, zero-backend) mode configuration
 * and Cloudflare R2 Shared Cache settings persisted in localStorage.
 */

export interface SharedCacheConfig {
  enabled: boolean;
  worker_url: string;
  token: string;
}

export interface SharedCacheStatus {
  enabled: boolean;
  configured: boolean;
  worker_url: string;
  has_token: boolean;
  circuit_open: boolean;
  read_only: boolean;
}

const STORAGE_KEY = "amdw.serverless.sharedCache.v1";

/**
 * Returns true when running in 100% backend-free static mode:
 * - Built with `VITE_STANDALONE=true` (`npm run build:static` / `npm run dev:static`)
 * - Or opened with `?standalone=1` in the URL for instant testing
 */
export function isStandaloneMode(): boolean {
  try {
    if ((import.meta as any)?.env?.VITE_STANDALONE === "true") {
      return true;
    }
  } catch {
    // ignore outside Vite
  }
  if (typeof window !== "undefined") {
    try {
      const qs = new URLSearchParams(window.location.search);
      if (qs.get("standalone") === "1" || qs.get("standalone") === "true") {
        return true;
      }
    } catch {
      // ignore
    }
  }
  return false;
}

export function loadSharedCacheConfig(): SharedCacheConfig {
  const defaultWorkerUrl =
    ((import.meta as any)?.env?.VITE_SHARED_CACHE_URL as string | undefined) || "";
  const defaultToken =
    ((import.meta as any)?.env?.VITE_SHARED_CACHE_TOKEN as string | undefined) || "";
  const defaultEnabled = Boolean(defaultWorkerUrl);

  if (typeof localStorage === "undefined") {
    return { enabled: defaultEnabled, worker_url: defaultWorkerUrl, token: defaultToken };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { enabled: defaultEnabled, worker_url: defaultWorkerUrl, token: defaultToken };
    }
    const parsed = JSON.parse(raw);
    return {
      enabled: Boolean(parsed.enabled),
      worker_url: typeof parsed.worker_url === "string" ? parsed.worker_url.trim().replace(/\/+$/, "") : defaultWorkerUrl,
      token: typeof parsed.token === "string" ? parsed.token.trim() : defaultToken,
    };
  } catch {
    return { enabled: defaultEnabled, worker_url: defaultWorkerUrl, token: defaultToken };
  }
}

export function saveSharedCacheConfig(patch: Partial<SharedCacheConfig>): SharedCacheConfig {
  const current = loadSharedCacheConfig();
  const next: SharedCacheConfig = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled,
    worker_url:
      patch.worker_url !== undefined
        ? patch.worker_url.trim().replace(/\/+$/, "")
        : current.worker_url,
    token: patch.token !== undefined ? patch.token.trim() : current.token,
  };
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore quota errors
    }
  }
  return next;
}
