/**
 * Platform-aware data availability helper (V5).
 * Ensures zero "dead stats" (0% / N/A cards) when a specific ZIP export
 * (e.g., YouTube Music Takeout vs Apple Music vs Spotify) lacks certain fields,
 * while preserving full multi-platform combination support.
 */

import type { ProfileCapabilities } from "../api/client";

export interface PlatformAvailability {
  platforms: string[];
  isMultiPlatform: boolean;
  hasSkips: boolean;
  hasDevices: boolean;
  hasOffline: boolean;
  hasIncognito: boolean;
  hasGeo: boolean;
  hasGenres: boolean;
}

export function getPlatformAvailability(caps: ProfileCapabilities | null | undefined): PlatformAvailability {
  const platforms = (caps?.platforms ?? []).filter(
    (p) => p !== "extension_bridge" && p !== "preview_audio" && p !== "youtube_iframe"
  );
  const raw = (caps || {}) as Record<string, unknown>;
  return {
    platforms,
    isMultiPlatform: platforms.length > 1,
    hasSkips: raw.has_skip_reason !== false,
    hasDevices: caps?.has_devices !== false,
    hasOffline: raw.has_offline_flag !== false,
    hasIncognito: Boolean(caps?.has_incognito_flag),
    hasGeo: raw.has_country_code !== false,
    hasGenres: raw.has_genres !== false,
  };
}
