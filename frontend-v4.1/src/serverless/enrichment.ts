/**
 * Browser-Native Enrichment, Full-Track YouTube Music Resolution,
 * Vinyl 3D Pressing (MusicBrainz + Cover Art Archive), BPM & Lyrics Engine.
 *
 * Full-track YouTube Music resolution cascade (0 EUR, no backend):
 * 1. Local IndexedDB cache (`track.youtube_video_id` — also auto-populated by YouTube Music Takeout imports)
 * 2. Cloudflare R2 Shared Cache (`tracks/{key}.json` -> `video_id`, shared across users)
 * 3. Cloudflare Worker `/v1/ytmusic/search` (InnerTube WEB_REMIX, identical to ytmusicapi)
 * 4. MusicBrainz `url-rels` (CORS-native official YouTube links)
 * 5. Piped public API fallback (CORS-native)
 * 6. iTunes 30s preview fallback if no full YouTube videoId is reachable
 */

import type { EnrichmentSnapshot } from "../api/types";
import { serverlessDb, type StoredTrackMeta, type StoredVinylPressing } from "./db";
import { sharedCacheClient } from "./sharedCache";

type Listener = (snap: EnrichmentSnapshot) => void;

const GENRE_BPM_PRIORS: Record<string, [number, string]> = {
  electronic: [124, "F# minor"],
  dance: [126, "A minor"],
  house: [124, "G minor"],
  techno: [132, "C minor"],
  "hip-hop/rap": [92, "C minor"],
  rap: [94, "D minor"],
  rock: [120, "E minor"],
  alternative: [118, "G major"],
  indie: [115, "C major"],
  pop: [116, "A minor"],
  jazz: [112, "D minor"],
  classical: [86, "C major"],
  "r&b/soul": [88, "Eb major"],
  metal: [142, "E minor"],
  folk: [104, "G major"],
};

export interface ResolvePlaybackResult {
  ok: boolean;
  cached: boolean;
  provider: "youtube_iframe" | "itunes_preview" | "none";
  track_key: string;
  album_key: string | null;
  duration_ms: number | null;
  video_id: string | null;
  url: string | null;
  preview_url: string | null;
  artwork_url: string | null;
}

class BrowserEnrichmentEngine {
  private nativeFetch: typeof fetch;
  private running = false;
  private abortController: AbortController | null = null;
  private listeners = new Set<Listener>();
  private snapshot: EnrichmentSnapshot = {
    running: false,
    phase: "idle",
    total: 0,
    completed: 0,
    enriched: 0,
    not_found: 0,
    with_artwork: 0,
    with_artist: 0,
    with_year: 0,
    current_track: null,
    last_update: null,
    version: 1,
  };

  constructor() {
    this.nativeFetch = typeof window !== "undefined" ? window.fetch.bind(window) : fetch;
  }

  setNativeFetch(fn: typeof fetch): void {
    this.nativeFetch = fn;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    this.snapshot.last_update = new Date().toISOString();
    this.snapshot.version += 1;
    const copy = { ...this.snapshot };
    for (const fn of this.listeners) {
      try {
        fn(copy);
      } catch {
        // ignore listener errors
      }
    }
  }

  getSnapshot(): EnrichmentSnapshot {
    const all = Object.values(serverlessDb.tracks);
    this.snapshot.total = all.length;
    this.snapshot.with_artwork = all.filter((t) => Boolean(t.artwork_url)).length;
    this.snapshot.with_artist = all.filter((t) => Boolean(t.artist_name)).length;
    this.snapshot.with_year = all.filter((t) => Boolean(t.release_year)).length;
    this.snapshot.enriched = all.filter((t) => t.enriched).length;
    this.snapshot.not_found = all.filter((t) => t.not_found).length;
    this.snapshot.completed = this.snapshot.enriched + this.snapshot.not_found;
    this.snapshot.r2_active = sharedCacheClient.isActive();
    this.snapshot.r2_hits = this.snapshot.r2_hits ?? 0;
    this.snapshot.r2_writes = this.snapshot.r2_writes ?? 0;
    this.snapshot.r2_misses = this.snapshot.r2_misses ?? 0;
    return { ...this.snapshot };
  }

  notifyConfigChanged(): void {
    this.getSnapshot();
    this.emit();
  }

  stop(): EnrichmentSnapshot {
    this.running = false;
    this.abortController?.abort();
    this.abortController = null;
    this.snapshot.running = false;
    this.snapshot.phase = "stopped";
    this.snapshot.current_track = null;
    this.emit();
    return this.getSnapshot();
  }

  repairMissing(): number {
    let count = 0;
    for (const t of Object.values(serverlessDb.tracks)) {
      if (!t.artwork_url) {
        t.enriched = false;
        t.not_found = false;
        count += 1;
      }
    }
    serverlessDb.schedulePersist();
    return count;
  }

  async enrichSingleTrack(track: StoredTrackMeta, signal?: AbortSignal): Promise<boolean> {
    const cacheKey = await sharedCacheClient.trackAssetKey(track.artist_name, track.song_name);
    const r2Active = sharedCacheClient.isActive();
    this.snapshot.r2_active = r2Active;
    const cached = await sharedCacheClient.getJson<Record<string, any>>("tracks", cacheKey);
    if (cached && (cached.artwork_url || cached.preview_url || cached.release_year || cached.video_id)) {
      if (cached.artwork_url) track.artwork_url = String(cached.artwork_url);
      if (cached.preview_url) track.preview_url = String(cached.preview_url);
      if (cached.video_id && !track.youtube_video_id) track.youtube_video_id = String(cached.video_id);
      if (cached.release_year) track.release_year = Number(cached.release_year);
      if (cached.genre && track.genre === "Unknown") track.genre = String(cached.genre);
      if (cached.duration_ms && !track.duration_ms) track.duration_ms = Number(cached.duration_ms);
      if (cached.bpm && !track.bpm) track.bpm = Number(cached.bpm);
      if (cached.musical_key && !track.musical_key) track.musical_key = String(cached.musical_key);
      track.enriched = true;
      track.not_found = false;
      this.snapshot.r2_hits = (this.snapshot.r2_hits ?? 0) + 1;
      this.snapshot.last_source = "r2";
      return true;
    }
    if (r2Active) {
      this.snapshot.r2_misses = (this.snapshot.r2_misses ?? 0) + 1;
    }

    const cleanArtist = track.artist_name.trim();
    const cleanSong = track.song_name.trim();
    const term =
      cleanArtist && cleanSong.toLowerCase().startsWith(cleanArtist.toLowerCase())
        ? cleanSong
        : `${cleanArtist} ${cleanSong}`.trim();

    let artwork: string | null = null;
    let preview: string | null = null;
    let year: number | null = null;
    let genre: string | null = null;
    let durationMs: number | null = null;

    // 1. If Cloudflare Worker is active, use /v1/meta/search (zero browser CORS issues!)
    if (r2Active) {
      const cfg = sharedCacheClient.getConfig();
      const headers: Record<string, string> = {};
      if (cfg.token) headers["X-AMDW-Token"] = cfg.token;
      try {
        const wRes = await this.nativeFetch(
          `${cfg.worker_url}/v1/meta/search?song=${encodeURIComponent(cleanSong)}&artist=${encodeURIComponent(cleanArtist)}`,
          { headers, signal }
        );
        if (wRes.ok) {
          const wData = await wRes.json();
          if (wData?.ok) {
            artwork = wData.artwork_url || null;
            preview = wData.preview_url || null;
            year = wData.release_year || null;
            genre = wData.genre || null;
            durationMs = wData.duration_ms || null;
          }
        }
      } catch {
        // fall through to direct browser resolvers
      }
    }

    // 2. Fallback to direct iTunes Search API
    if (!artwork && !preview) {
      const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=3`;
      try {
        const res = await this.nativeFetch(url, { signal });
        if (res.ok) {
          const data = await res.json();
          const hit = Array.isArray(data?.results) ? data.results[0] : null;
          if (hit) {
            artwork =
              typeof hit.artworkUrl100 === "string"
                ? hit.artworkUrl100.replace("100x100bb", "600x600bb")
                : null;
            preview = typeof hit.previewUrl === "string" ? hit.previewUrl : null;
            year = typeof hit.releaseDate === "string" ? Number(hit.releaseDate.slice(0, 4)) || null : null;
            genre = typeof hit.primaryGenreName === "string" ? hit.primaryGenreName : null;
            durationMs = typeof hit.trackTimeMillis === "number" ? hit.trackTimeMillis : null;
          }
        }
      } catch {
        // iTunes may be CORS-blocked on some origins -> fall through to MusicBrainz
      }
    }

    // 3. CORS-native MusicBrainz + Cover Art Archive fallback
    if (!artwork && cleanArtist && (track.album_name || cleanSong)) {
      try {
        const alb = track.album_name || cleanSong;
        const q = encodeURIComponent(`releasegroup:"${alb}" AND artist:"${cleanArtist}"`);
        const mbRes = await this.nativeFetch(
          `https://musicbrainz.org/ws/2/release-group/?query=${q}&fmt=json&limit=1`,
          { signal }
        );
        if (mbRes.ok) {
          const mb = await mbRes.json();
          const rgId = mb?.["release-groups"]?.[0]?.id;
          if (rgId) {
            artwork = `https://coverartarchive.org/release-group/${rgId}/front-500`;
          }
        }
      } catch {
        // ignore
      }
    }

    if (!artwork && !preview) {
      return false;
    }

    if (artwork) track.artwork_url = artwork;
    if (preview) track.preview_url = preview;
    if (year) track.release_year = year;
    if (genre && track.genre === "Unknown") track.genre = genre;
    if (durationMs) track.duration_ms = durationMs;
    track.enriched = true;
    track.not_found = false;
    this.snapshot.last_source = "itunes";

    // Propagate artwork & release_year to sibling tracks of the same album immediately
    if (artwork && track.album_group_key) {
      for (const sib of Object.values(serverlessDb.tracks)) {
        if (sib.album_group_key === track.album_group_key) {
          if (!sib.artwork_url) sib.artwork_url = artwork;
          if (!sib.release_year && year) sib.release_year = year;
          if (sib.genre === "Unknown" && genre) sib.genre = genre;
        }
      }
    }

    if (r2Active) {
      void sharedCacheClient
        .putJson("tracks", cacheKey, {
          artwork_url: track.artwork_url,
          preview_url: track.preview_url,
          video_id: track.youtube_video_id || undefined,
          release_year: track.release_year,
          genre: track.genre,
          duration_ms: track.duration_ms,
          source: "itunes-browser",
        })
        .then((ok) => {
          if (ok) {
            this.snapshot.r2_writes = (this.snapshot.r2_writes ?? 0) + 1;
            this.emit();
          }
        });
    }

    return true;
  }

  start(): EnrichmentSnapshot {
    if (this.running) return this.getSnapshot();
    this.running = true;
    this.abortController = new AbortController();
    this.snapshot.running = true;
    this.snapshot.phase = "enriching";
    this.emit();

    const signal = this.abortController.signal;
    void (async () => {
      // Smart priority queue:
      // 1. One representative track per top album (fills 3D vinyl crate & Top Albums/Artists in seconds!)
      // 2. Remaining tracks sorted by play count descending
      const playCounts = new Map<string, number>();
      const albumPlays = new Map<string, number>();
      for (const e of serverlessDb.events) {
        playCounts.set(e.track_key, (playCounts.get(e.track_key) || 0) + 1);
        albumPlays.set(e.album_group_key, (albumPlays.get(e.album_group_key) || 0) + 1);
      }

      const pending = Object.values(serverlessDb.tracks)
        .filter((t) => !t.enriched && !t.not_found)
        .sort((a, b) => (playCounts.get(b.track_key) || 0) - (playCounts.get(a.track_key) || 0));

      const seenAlbums = new Set<string>();
      const topAlbumReps: StoredTrackMeta[] = [];
      const rest: StoredTrackMeta[] = [];
      for (const t of pending) {
        if (t.album_group_key && !seenAlbums.has(t.album_group_key) && topAlbumReps.length < 40) {
          seenAlbums.add(t.album_group_key);
          topAlbumReps.push(t);
        } else {
          rest.push(t);
        }
      }
      topAlbumReps.sort(
        (a, b) => (albumPlays.get(b.album_group_key) || 0) - (albumPlays.get(a.album_group_key) || 0)
      );
      const queue = [...topAlbumReps, ...rest];

      let consecutiveErrors = 0;
      for (const track of queue) {
        if (!this.running || signal.aborted) break;
        this.snapshot.current_track = `${track.artist_name} — ${track.song_name}`;
        this.emit();
        const ok = await this.enrichSingleTrack(track, signal);
        this.getSnapshot();
        this.emit();

        if (this.snapshot.last_source === "r2") {
          consecutiveErrors = 0;
          await new Promise((r) => setTimeout(r, 20)); // R2 cache hits are near-instant
        } else if (ok) {
          consecutiveErrors = 0;
          await new Promise((r) => setTimeout(r, 1100)); // Respect iTunes ~20 req/min public limit
        } else {
          consecutiveErrors += 1;
          const backoffMs = Math.min(15_000, 1500 * Math.pow(2, Math.min(4, consecutiveErrors - 1)));
          await new Promise((r) => setTimeout(r, backoffMs));
        }
      }
      serverlessDb.schedulePersist();
      this.running = false;
      this.snapshot.running = false;
      this.snapshot.phase = "done";
      this.snapshot.current_track = null;
      this.getSnapshot();
      this.emit();
    })();

    return this.getSnapshot();
  }

  /** Resolves a YouTube Music videoId via Worker InnerTube -> MusicBrainz url-rels -> Piped API. */
  async resolveYouTubeVideoId(artist: string, title: string, album = ""): Promise<string | null> {
    // 1. Cloudflare Worker /v1/ytmusic/search (InnerTube WEB_REMIX, identical to ytmusicapi)
    if (sharedCacheClient.isActive()) {
      const cfg = sharedCacheClient.getConfig();
      const qs = new URLSearchParams({ song: title, artist, album });
      const headers: Record<string, string> = {};
      if (cfg.token) headers["X-AMDW-Token"] = cfg.token;
      try {
        const res = await this.nativeFetch(`${cfg.worker_url}/v1/ytmusic/search?${qs.toString()}`, {
          headers,
        });
        if (res.ok) {
          const data = await res.json();
          if (typeof data?.video_id === "string" && data.video_id.length === 11) {
            return data.video_id;
          }
        }
      } catch {
        // fall through to direct browser resolvers
      }
    }

    // 2. MusicBrainz recording url-rels (100% CORS-native)
    if (artist && title) {
      try {
        const q = encodeURIComponent(`recording:"${title}" AND artist:"${artist}"`);
        const mbRes = await this.nativeFetch(
          `https://musicbrainz.org/ws/2/recording/?query=${q}&fmt=json&limit=2`
        );
        if (mbRes.ok) {
          const mbData = await mbRes.json();
          const mbid = mbData?.recordings?.[0]?.id;
          if (mbid) {
            const relRes = await this.nativeFetch(
              `https://musicbrainz.org/ws/2/recording/${mbid}?inc=url-rels&fmt=json`
            );
            if (relRes.ok) {
              const relData = await relRes.json();
              for (const rel of relData?.relations || []) {
                const resUrl = String(rel?.url?.resource || "");
                const m =
                  resUrl.match(/[?&]v=([a-zA-Z0-9_-]{11})/) ||
                  resUrl.match(/youtu\.be\/([a-zA-Z0-9_-]{11})/);
                if (m) return m[1];
              }
            }
          }
        }
      } catch {
        // ignore network failure
      }
    }

    // 3. Public Piped API fallback (CORS-enabled YouTube Music search)
    const pipedQuery = encodeURIComponent(`${artist} ${title}`.trim());
    for (const host of ["https://pipedapi.kavin.rocks", "https://api.piped.private.coffee"]) {
      try {
        const res = await this.nativeFetch(
          `${host}/search?q=${pipedQuery}&filter=music_songs`
        );
        if (!res.ok) continue;
        const data = await res.json();
        const items = Array.isArray(data?.items) ? data.items : [];
        for (const it of items) {
          const u = String(it?.url || "");
          const m = u.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
          if (m) return m[1];
        }
      } catch {
        // try next mirror
      }
    }

    return null;
  }

  async resolvePlayback(params: {
    artist: string;
    title: string;
    album?: string;
    track_key?: string;
    force_refresh?: boolean;
  }): Promise<ResolvePlaybackResult> {
    const existing =
      (params.track_key ? serverlessDb.tracks[params.track_key] : undefined) ||
      Object.values(serverlessDb.tracks).find(
        (t) =>
          t.artist_name.toLowerCase() === params.artist.toLowerCase() &&
          t.song_name.toLowerCase() === params.title.toLowerCase()
      );

    const tkey = existing?.track_key || params.track_key || `${params.artist}::${params.title}`;
    const albumKey = existing?.album_group_key ?? null;
    let videoId = !params.force_refresh ? existing?.youtube_video_id ?? null : null;
    let previewUrl = existing?.preview_url ?? null;
    let artworkUrl = existing?.artwork_url ?? null;
    let durationMs = existing?.duration_ms || null;

    // 1. Instant local cache hit with full YouTube videoId
    if (videoId) {
      return {
        ok: true,
        cached: true,
        provider: "youtube_iframe",
        track_key: tkey,
        album_key: albumKey,
        duration_ms: durationMs,
        video_id: videoId,
        url: `https://music.youtube.com/watch?v=${videoId}`,
        preview_url: previewUrl,
        artwork_url: artworkUrl,
      };
    }

    // 2. Check Cloudflare R2 Shared Cache for video_id / preview / artwork
    const cacheKey = await sharedCacheClient.trackAssetKey(params.artist, params.title);
    if (!params.force_refresh) {
      const cached = await sharedCacheClient.getJson<Record<string, any>>("tracks", cacheKey);
      if (cached) {
        if (typeof cached.video_id === "string" && cached.video_id.length === 11) {
          videoId = cached.video_id;
        }
        if (!previewUrl && cached.preview_url) previewUrl = String(cached.preview_url);
        if (!artworkUrl && cached.artwork_url) artworkUrl = String(cached.artwork_url);
        if (!durationMs && cached.duration_ms) durationMs = Number(cached.duration_ms);
      }
    }

    // 3. Live YouTube Music full-track resolution
    if (!videoId) {
      videoId = await this.resolveYouTubeVideoId(params.artist, params.title, params.album || "");
    }

    // 4. Also ensure artwork / preview fallback if missing
    if (!artworkUrl || (!videoId && !previewUrl)) {
      const temp: StoredTrackMeta = existing || {
        track_key: tkey,
        song_name: params.title,
        artist_name: params.artist,
        artist_group_key: params.artist.toLowerCase(),
        album_name: params.album || params.title,
        album_group_key: albumKey || `${params.artist.toLowerCase()}::${(params.album || params.title).toLowerCase()}`,
        genre: "Unknown",
        release_year: null,
        duration_ms: durationMs || 0,
        artwork_url: artworkUrl,
        preview_url: previewUrl,
        youtube_video_id: videoId,
        bpm: null,
        musical_key: null,
        country_iso: null,
        country_name: null,
        city: null,
        lat: null,
        lng: null,
        enriched: false,
      };
      await this.enrichSingleTrack(temp);
      if (temp.artwork_url) artworkUrl = temp.artwork_url;
      if (temp.preview_url) previewUrl = temp.preview_url;
      if (temp.duration_ms) durationMs = temp.duration_ms;
    }

    // Persist locally & populate Cloudflare R2 shared cache
    if (existing) {
      if (videoId) existing.youtube_video_id = videoId;
      if (artworkUrl) existing.artwork_url = artworkUrl;
      if (previewUrl) existing.preview_url = previewUrl;
      serverlessDb.schedulePersist();
    }

    if (videoId) {
      void sharedCacheClient.putJson("tracks", cacheKey, {
        video_id: videoId,
        artwork_url: artworkUrl,
        preview_url: previewUrl,
        duration_ms: durationMs,
        source: "ytmusic-browser",
      });
    }

    return {
      ok: Boolean(videoId || previewUrl),
      cached: false,
      provider: videoId ? "youtube_iframe" : previewUrl ? "itunes_preview" : "none",
      track_key: tkey,
      album_key: albumKey,
      duration_ms: durationMs,
      video_id: videoId,
      url: videoId ? `https://music.youtube.com/watch?v=${videoId}` : null,
      preview_url: previewUrl,
      artwork_url: artworkUrl,
    };
  }

  /** Enriches a 3D vinyl album pressing via R2 Shared Cache -> MusicBrainz + Cover Art Archive (CORS-native). */
  async enrichVinylPressing(albumKey: string, albumName: string, artistName: string): Promise<StoredVinylPressing> {
    const metaKey = await sharedCacheClient.metaAssetKey(albumKey);
    const cached = await sharedCacheClient.getJson<Record<string, any>>("meta", metaKey);
    if (cached && cached.label_name) {
      const pressing: StoredVinylPressing = {
        album_key: albumKey,
        label_name: String(cached.label_name),
        catalog_number: String(cached.catalog_number || "AMDW-LP"),
        country: String(cached.country || "FR"),
        disc_count: Number(cached.disc_count || 1),
        vinyl_color_hex: String(cached.vinyl_color_hex || "#141414"),
        has_real_pressing: Boolean(cached.has_real_pressing ?? true),
        back_cover_url: cached.back_cover_url ? String(cached.back_cover_url) : null,
        medium_label_url: cached.medium_label_url ? String(cached.medium_label_url) : null,
      };
      serverlessDb.pressings[albumKey] = pressing;
      serverlessDb.schedulePersist();
      return pressing;
    }

    let labelName = "Independent Pressing";
    let catalogNumber = "AMDW-LP";
    let country = "XW";
    let discCount = 1;
    let hasReal = false;
    let backCoverUrl: string | null = null;
    let mediumLabelUrl: string | null = null;

    try {
      const q = encodeURIComponent(`release:"${albumName}" AND artist:"${artistName}"`);
      const mbRes = await this.nativeFetch(
        `https://musicbrainz.org/ws/2/release/?query=${q}&fmt=json&limit=3`
      );
      if (mbRes.ok) {
        const data = await mbRes.json();
        const rel = Array.isArray(data?.releases) ? data.releases[0] : null;
        if (rel) {
          hasReal = true;
          const li = rel["label-info"]?.[0];
          if (li?.label?.name) labelName = String(li.label.name);
          if (li?.["catalog-number"]) catalogNumber = String(li["catalog-number"]);
          if (rel.country) country = String(rel.country);
          if (Array.isArray(rel.media) && rel.media.length > 0) discCount = rel.media.length;

          // Fetch Cover Art Archive (front/back/medium)
          if (rel.id) {
            const caaRes = await this.nativeFetch(`https://coverartarchive.org/release/${rel.id}`);
            if (caaRes.ok) {
              const caa = await caaRes.json();
              const imgs = Array.isArray(caa?.images) ? caa.images : [];
              for (const img of imgs) {
                const types: string[] = img.types || [];
                const u = img.thumbnails?.["500"] || img.thumbnails?.large || img.image;
                if (types.includes("Back") && !backCoverUrl && u) backCoverUrl = String(u);
                if (types.includes("Medium") && !mediumLabelUrl && u) mediumLabelUrl = String(u);
              }
            }
          }
        }
      }
    } catch {
      // keep defaults on offline/rate-limit
    }

    const pressing: StoredVinylPressing = {
      album_key: albumKey,
      label_name: labelName,
      catalog_number: catalogNumber,
      country,
      disc_count: discCount,
      vinyl_color_hex: "#141414",
      has_real_pressing: hasReal,
      back_cover_url: backCoverUrl,
      medium_label_url: mediumLabelUrl,
    };
    serverlessDb.pressings[albumKey] = pressing;
    serverlessDb.schedulePersist();

    if (hasReal) {
      void sharedCacheClient.putJson("meta", metaKey, pressing as unknown as Record<string, unknown>);
    }
    return pressing;
  }

  lookupTrackBpm(artist: string, song: string): {
    found: boolean;
    bpm: number | null;
    musical_key: string | null;
    source: string;
  } {
    const existing = Object.values(serverlessDb.tracks).find(
      (t) =>
        t.artist_name.toLowerCase() === artist.toLowerCase() &&
        t.song_name.toLowerCase() === song.toLowerCase()
    );
    if (existing?.bpm) {
      return {
        found: true,
        bpm: existing.bpm,
        musical_key: existing.musical_key,
        source: "local-catalog",
      };
    }
    const genre = (existing?.genre || "").toLowerCase();
    const prior = GENRE_BPM_PRIORS[genre];
    if (prior) {
      return { found: true, bpm: prior[0], musical_key: prior[1], source: "genre-prior" };
    }
    return { found: false, bpm: null, musical_key: null, source: "none" };
  }

  async fetchLyrics(artist: string, title: string, album?: string): Promise<Record<string, unknown>> {
    try {
      const qs = new URLSearchParams({ artist_name: artist, track_name: title });
      if (album) qs.set("album_name", album);
      const res = await this.nativeFetch(`https://lrclib.net/api/get?${qs.toString()}`);
      if (!res.ok) return { found: false, synced_lyrics: null, plain_lyrics: null };
      const data = await res.json();
      return {
        found: Boolean(data.syncedLyrics || data.plainLyrics),
        synced_lyrics: data.syncedLyrics || null,
        plain_lyrics: data.plainLyrics || null,
        instrumental: Boolean(data.instrumental),
      };
    } catch {
      return { found: false, synced_lyrics: null, plain_lyrics: null };
    }
  }
}

export const browserEnrichment = new BrowserEnrichmentEngine();
