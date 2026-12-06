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
import { cleanGroupKey, makeAlbumKey, serverlessDb, type StoredTrackMeta, type StoredVinylPressing } from "./db";
import { sharedCacheClient } from "./sharedCache";

/** Exact port of backend/app/normalize.py:similarity_score for strict artwork matching. */
function similarityScore(a: string | null | undefined, b: string | null | undefined): number {
  const ka = cleanGroupKey(a || "", true);
  const kb = cleanGroupKey(b || "", true);
  if (!ka || !kb) return 0;
  if (ka === kb) return 1;
  if (ka.includes(kb) || kb.includes(ka)) return 0.88;
  const ta = new Set(ka.split(" "));
  const tb = new Set(kb.split(" "));
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const w of ta) if (tb.has(w)) inter += 1;
  const union = ta.size + tb.size - inter;
  return union > 0 ? inter / union : 0;
}

type Listener = (snap: EnrichmentSnapshot) => void;

const COUNTRY_GEO: Record<string, [string, number, number]> = {
  FR: ["France", 46.6034, 1.8883],
  US: ["États-Unis", 39.8283, -98.5795],
  GB: ["Royaume-Uni", 54.0, -2.5],
  CA: ["Canada", 56.1304, -106.3468],
  AU: ["Australie", -25.2744, 133.7751],
  BE: ["Belgique", 50.8503, 4.3517],
  CH: ["Suisse", 46.8182, 8.2275],
  DE: ["Allemagne", 51.1657, 10.4515],
  IT: ["Italie", 41.8719, 12.5674],
  ES: ["Espagne", 40.4637, -3.7492],
  SE: ["Suède", 60.1282, 18.6435],
  NO: ["Norvège", 60.472, 8.4689],
  NL: ["Pays-Bas", 52.1326, 5.2913],
  IE: ["Irlande", 53.1424, -7.6921],
  JP: ["Japon", 36.2048, 138.2529],
  KR: ["Corée du Sud", 35.9078, 127.7669],
  BR: ["Brésil", -14.235, -51.9253],
  MX: ["Mexique", 23.6345, -102.5528],
  AR: ["Argentine", -38.4161, -63.6167],
  CO: ["Colombie", 4.5709, -74.2973],
  JM: ["Jamaïque", 18.1096, -77.2975],
  NZ: ["Nouvelle-Zélande", -40.9006, 174.886],
  PT: ["Portugal", 39.3999, -8.2245],
  PL: ["Pologne", 51.9194, 19.1451],
  RU: ["Russie", 61.524, 105.3188],
  ZA: ["Afrique du Sud", -30.5595, 22.9375],
  NG: ["Nigeria", 9.082, 8.6753],
  DZ: ["Algérie", 28.0339, 1.6596],
  MA: ["Maroc", 31.7917, -7.0926],
  IS: ["Islande", 64.9631, -19.0208],
  DK: ["Danemark", 56.2639, 9.5018],
  FI: ["Finlande", 61.9241, 25.7482],
  AT: ["Autriche", 47.5162, 14.5501],
};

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

  private applyTrackAlbum(track: StoredTrackMeta, albumName: string | null | undefined): void {
    const clean = (albumName || "").trim();
    if (!clean || clean.toLowerCase() === "single / inconnu") return;
    const cur = (track.album_name || "").trim();
    if (!cur || cur.toLowerCase() === "single / inconnu" || cur === track.song_name) {
      track.album_name = clean;
      track.album_group_key = makeAlbumKey(track.artist_name, clean);
    }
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
      if (cached.album_name) this.applyTrackAlbum(track, String(cached.album_name));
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

    const cleanArtist = (track.artist_name || "").trim();
    const cleanSong = (track.song_name || "").trim();
    const cleanAlbum = (track.album_name || "").trim();
    const hasRealAlbum = Boolean(
      cleanAlbum &&
        cleanAlbum.toLowerCase() !== "single / inconnu" &&
        cleanAlbum.toLowerCase() !== cleanSong.toLowerCase()
    );

    let artwork: string | null = null;
    let preview: string | null = null;
    let year: number | null = null;
    let genre: string | null = null;
    let albumName: string | null = null;
    let durationMs: number | null = null;
    let verifiedAlbumMatch = false;

    // 0. Exact iTunes Track ID lookup when Apple Music ID is known (100% exact cover!)
    if (track.apple_song_id && /^\d+$/.test(track.apple_song_id)) {
      try {
        const lRes = await this.nativeFetch(
          `https://itunes.apple.com/lookup?id=${encodeURIComponent(track.apple_song_id)}`,
          { signal }
        );
        if (lRes.ok) {
          const lData = await lRes.json();
          const hit = Array.isArray(lData?.results) ? lData.results[0] : null;
          if (hit) {
            artwork =
              typeof hit.artworkUrl100 === "string"
                ? hit.artworkUrl100.replace("100x100bb", "600x600bb")
                : null;
            preview = typeof hit.previewUrl === "string" ? hit.previewUrl : null;
            year = typeof hit.releaseDate === "string" ? Number(hit.releaseDate.slice(0, 4)) || null : null;
            genre = typeof hit.primaryGenreName === "string" ? hit.primaryGenreName : null;
            albumName = typeof hit.collectionName === "string" ? hit.collectionName : null;
            durationMs = typeof hit.trackTimeMillis === "number" ? hit.trackTimeMillis : null;
            if (artwork) verifiedAlbumMatch = true;
          }
        }
      } catch {
        // fall through
      }
    }

    // 1. Scored iTunes Search API (exact port of backend/app/enrichment.py:537-571)
    if (!artwork && !preview) {
      const term = hasRealAlbum
        ? `${cleanSong} ${cleanAlbum}`.trim()
        : cleanArtist
        ? `${cleanSong} ${cleanArtist}`.trim()
        : cleanSong;
      const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=8`;
      try {
        const res = await this.nativeFetch(url, { signal });
        if (res.ok) {
          const data = await res.json();
          const results: any[] = Array.isArray(data?.results) ? data.results : [];
          let bestHit: any = null;
          let bestScore = 0;
          let bestAlbumSim = 0;
          for (const item of results) {
            const sSong = similarityScore(cleanSong, item.trackName);
            const sAlbum = hasRealAlbum ? similarityScore(cleanAlbum, item.collectionName) : 0.5;
            const sArt = cleanArtist ? similarityScore(cleanArtist, item.artistName) : 0.5;
            if (cleanArtist && sArt < 0.4) continue;
            if (hasRealAlbum && sAlbum < 0.35) continue;
            const score = sSong * 0.55 + sAlbum * 0.30 + sArt * 0.15;
            if (sSong >= 0.45 && score > bestScore) {
              bestScore = score;
              bestHit = item;
              bestAlbumSim = sAlbum;
            }
          }
          if (bestHit && bestScore >= 0.52) {
            artwork =
              typeof bestHit.artworkUrl100 === "string"
                ? bestHit.artworkUrl100.replace("100x100bb", "600x600bb")
                : null;
            preview = typeof bestHit.previewUrl === "string" ? bestHit.previewUrl : null;
            year = typeof bestHit.releaseDate === "string" ? Number(bestHit.releaseDate.slice(0, 4)) || null : null;
            genre = typeof bestHit.primaryGenreName === "string" ? bestHit.primaryGenreName : null;
            albumName = typeof bestHit.collectionName === "string" ? bestHit.collectionName : null;
            durationMs = typeof bestHit.trackTimeMillis === "number" ? bestHit.trackTimeMillis : null;
            verifiedAlbumMatch = hasRealAlbum && bestAlbumSim >= 0.6;
          }
        }
      } catch {
        // iTunes may be CORS-blocked on some origins -> fall through to Worker / MusicBrainz
      }
    }

    // 2. If Cloudflare Worker is active and iTunes was blocked/missed, use /v1/meta/search WITH album
    if (!artwork && !preview && r2Active) {
      const cfg = sharedCacheClient.getConfig();
      const headers: Record<string, string> = {};
      if (cfg.token) headers["X-AMDW-Token"] = cfg.token;
      try {
        const q = `song=${encodeURIComponent(cleanSong)}&artist=${encodeURIComponent(cleanArtist)}${
          hasRealAlbum ? `&album=${encodeURIComponent(cleanAlbum)}` : ""
        }`;
        const wRes = await this.nativeFetch(`${cfg.worker_url}/v1/meta/search?${q}`, { headers, signal });
        if (wRes.ok) {
          const wData = await wRes.json();
          if (wData?.ok) {
            artwork = wData.artwork_url || null;
            preview = wData.preview_url || null;
            year = wData.release_year || null;
            genre = wData.genre || null;
            albumName = wData.album_name || wData.collection_name || null;
            durationMs = wData.duration_ms || null;
          }
        }
      } catch {
        // fall through to MusicBrainz
      }
    }

    // 3. CORS-native MusicBrainz + Cover Art Archive fallback (strict album + artist match)
    if (!artwork && cleanArtist && hasRealAlbum) {
      try {
        const q = encodeURIComponent(`releasegroup:"${cleanAlbum}" AND artist:"${cleanArtist}"`);
        const mbRes = await this.nativeFetch(
          `https://musicbrainz.org/ws/2/release-group/?query=${q}&fmt=json&limit=3`,
          { signal }
        );
        if (mbRes.ok) {
          const mb = await mbRes.json();
          const rgs: any[] = Array.isArray(mb?.["release-groups"]) ? mb["release-groups"] : [];
          const bestRg = rgs.find(
            (rg) => similarityScore(cleanAlbum, rg?.title) >= 0.6
          );
          if (bestRg?.id) {
            artwork = `https://coverartarchive.org/release-group/${bestRg.id}/front-500`;
            verifiedAlbumMatch = true;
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
    if (year && !track.release_year) track.release_year = year;
    if (genre && track.genre === "Unknown") track.genre = genre;
    if (albumName) this.applyTrackAlbum(track, albumName);
    if (durationMs) track.duration_ms = durationMs;
    track.enriched = true;
    track.not_found = false;
    this.snapshot.last_source = "itunes";

    // Propagate artwork to sibling tracks ONLY when the album match was strictly verified (prevents wrong single/comp covers!)
    if (artwork && verifiedAlbumMatch && track.album_group_key) {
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
          album_name: track.album_name || undefined,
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

  /** Stage 1 Turbo: Batch iTunes Lookup (up to 100 apple_song_ids per single HTTP request!). */
  private async runBatchAppleIdLookup(tracks: StoredTrackMeta[], signal: AbortSignal): Promise<void> {
    const byId = new Map<string, StoredTrackMeta[]>();
    for (const t of tracks) {
      if (t.enriched || t.not_found) continue;
      if (t.apple_song_id && /^\d+$/.test(t.apple_song_id)) {
        const list = byId.get(t.apple_song_id) || [];
        list.push(t);
        byId.set(t.apple_song_id, list);
      }
    }
    const ids = Array.from(byId.keys());
    if (ids.length === 0) return;

    const byAlbum = new Map<string, StoredTrackMeta[]>();
    for (const t of Object.values(serverlessDb.tracks)) {
      if (t.album_group_key) {
        const arr = byAlbum.get(t.album_group_key) || [];
        arr.push(t);
        byAlbum.set(t.album_group_key, arr);
      }
    }

    const CHUNK = 100;
    for (let i = 0; i < ids.length; i += CHUNK) {
      if (!this.running || signal.aborted) break;
      const chunk = ids.slice(i, i + CHUNK);
      this.snapshot.current_track = `Lot Apple ID (${Math.min(i + CHUNK, ids.length)}/${ids.length})…`;
      this.emit();
      try {
        const res = await this.nativeFetch(
          `https://itunes.apple.com/lookup?id=${chunk.join(",")}`,
          { signal }
        );
        if (res.ok) {
          const data = await res.json();
          const results: any[] = Array.isArray(data?.results) ? data.results : [];
          for (const hit of results) {
            const tid = String(hit.trackId || "");
            const targets = byId.get(tid);
            if (!targets) continue;
            const art =
              typeof hit.artworkUrl100 === "string"
                ? hit.artworkUrl100.replace("100x100bb", "600x600bb")
                : null;
            const prev = typeof hit.previewUrl === "string" ? hit.previewUrl : null;
            const yr = typeof hit.releaseDate === "string" ? Number(hit.releaseDate.slice(0, 4)) || null : null;
            const gn = typeof hit.primaryGenreName === "string" ? hit.primaryGenreName : null;
            const dur = typeof hit.trackTimeMillis === "number" ? hit.trackTimeMillis : null;
            for (const tr of targets) {
              if (art) tr.artwork_url = art;
              if (prev) tr.preview_url = prev;
              if (yr && !tr.release_year) tr.release_year = yr;
              if (gn && tr.genre === "Unknown") tr.genre = gn;
              if (dur) tr.duration_ms = dur;
              tr.enriched = true;
              tr.not_found = false;
              if (art && tr.album_group_key) {
                for (const sib of byAlbum.get(tr.album_group_key) || []) {
                  if (!sib.artwork_url) sib.artwork_url = art;
                  if (!sib.release_year && yr) sib.release_year = yr;
                  if (sib.genre === "Unknown" && gn) sib.genre = gn;
                }
              }
            }
          }
          this.snapshot.last_source = "itunes";
          this.getSnapshot();
          this.emit();
        }
      } catch {
        // continue to next chunk
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    serverlessDb.schedulePersist();
  }

  /** Stage 1.5 Turbo: Artist-catalog iTunes sweep (1 request = up to 200 songs with real album, genre & HD cover!). */
  private async runArtistCatalogSweep(
    allTracks: StoredTrackMeta[],
    playCounts: Map<string, number>,
    signal: AbortSignal
  ): Promise<void> {
    const artistGroups = new Map<string, { name: string; plays: number; tracks: StoredTrackMeta[] }>();
    for (const t of allTracks) {
      if (!t.artist_group_key || t.artist_name === "Artiste inconnu" || t.artist_name === "YouTube Music") continue;
      const needsAlbum = !t.album_name || t.album_name === t.song_name;
      const needsGenre = !t.genre || t.genre === "Unknown";
      const needsArt = !t.artwork_url;
      if (!needsAlbum && !needsGenre && !needsArt) continue;
      const cur = artistGroups.get(t.artist_group_key) || { name: t.artist_name, plays: 0, tracks: [] };
      cur.plays += playCounts.get(t.track_key) || 1;
      cur.tracks.push(t);
      artistGroups.set(t.artist_group_key, cur);
    }

    const topArtists = Array.from(artistGroups.values())
      .filter((a) => a.tracks.length >= 2)
      .sort((a, b) => b.plays - a.plays)
      .slice(0, 80);

    if (topArtists.length === 0) return;

    let idx = 0;
    const CONCURRENCY = 6;
    const worker = async () => {
      while (this.running && !signal.aborted && idx < topArtists.length) {
        const artist = topArtists[idx++];
        this.snapshot.current_track = `Catalogue artiste : ${artist.name} (${idx}/${topArtists.length})…`;
        this.emit();
        try {
          const res = await this.nativeFetch(
            `https://itunes.apple.com/search?term=${encodeURIComponent(artist.name)}&media=music&entity=song&limit=200`,
            { signal }
          );
          if (res.ok) {
            const data = await res.json();
            const results: any[] = Array.isArray(data?.results) ? data.results : [];
            const matchedArtistResults = results.filter(
              (item) => similarityScore(artist.name, item.artistName) >= 0.5
            );
            if (matchedArtistResults.length > 0) {
              // Compute dominant genre for this artist
              const genreCounts = new Map<string, number>();
              for (const item of matchedArtistResults) {
                const g = typeof item.primaryGenreName === "string" ? item.primaryGenreName.trim() : "";
                if (g) genreCounts.set(g, (genreCounts.get(g) || 0) + 1);
              }
              let dominantGenre: string | null = null;
              let bestGenreCount = 0;
              for (const [g, c] of genreCounts.entries()) {
                if (c > bestGenreCount) {
                  bestGenreCount = c;
                  dominantGenre = g;
                }
              }

              // Match each track of this artist against the 200-song catalog
              for (const tr of artist.tracks) {
                let bestHit: any = null;
                let bestSim = 0;
                for (const item of matchedArtistResults) {
                  const s = similarityScore(tr.song_name, item.trackName);
                  if (s >= 0.72 && s > bestSim) {
                    bestSim = s;
                    bestHit = item;
                  }
                }
                if (bestHit) {
                  const art =
                    typeof bestHit.artworkUrl100 === "string"
                      ? bestHit.artworkUrl100.replace("100x100bb", "600x600bb")
                      : null;
                  const prev = typeof bestHit.previewUrl === "string" ? bestHit.previewUrl : null;
                  const yr =
                    typeof bestHit.releaseDate === "string"
                      ? Number(bestHit.releaseDate.slice(0, 4)) || null
                      : null;
                  const gn = typeof bestHit.primaryGenreName === "string" ? bestHit.primaryGenreName : dominantGenre;
                  const alb = typeof bestHit.collectionName === "string" ? bestHit.collectionName : null;
                  const dur = typeof bestHit.trackTimeMillis === "number" ? bestHit.trackTimeMillis : null;

                  if (art && !tr.artwork_url) tr.artwork_url = art;
                  if (prev && !tr.preview_url) tr.preview_url = prev;
                  if (yr && !tr.release_year) tr.release_year = yr;
                  if (gn && tr.genre === "Unknown") tr.genre = gn;
                  if (alb) this.applyTrackAlbum(tr, alb);
                  if (dur && !tr.duration_ms) tr.duration_ms = dur;
                  tr.enriched = true;
                  tr.not_found = false;
                } else if (dominantGenre && tr.genre === "Unknown") {
                  // Even if this specific song wasn't in the top 200, classify its genre immediately!
                  tr.genre = dominantGenre;
                }
              }
              this.snapshot.last_source = "itunes";
              this.getSnapshot();
              this.emit();
            }
          }
        } catch {
          // ignore transient error
        }
        await new Promise((r) => setTimeout(r, 80));
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
    serverlessDb.schedulePersist();
  }

  /** Stage 2 Turbo: Album-level search (1 request resolves ALL tracks of an album with strict similarity!). */
  private async enrichAlbumBatch(
    albumKey: string,
    albumName: string,
    artistName: string,
    siblings: StoredTrackMeta[],
    signal: AbortSignal
  ): Promise<boolean> {
    if (!albumName || albumName.toLowerCase() === "single / inconnu") return false;
    const term = artistName ? `${artistName} ${albumName}`.trim() : albumName;
    try {
      const res = await this.nativeFetch(
        `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=album&limit=6`,
        { signal }
      );
      if (!res.ok) return false;
      const data = await res.json();
      const results: any[] = Array.isArray(data?.results) ? data.results : [];
      let best: any = null;
      let bestScore = 0;
      for (const item of results) {
        const sAlb = similarityScore(albumName, item.collectionName);
        const sArt = artistName ? similarityScore(artistName, item.artistName) : 0.6;
        if (artistName && sArt < 0.45) continue;
        if (sAlb < 0.6) continue;
        const sc = sAlb * 0.65 + sArt * 0.35;
        if (sc > bestScore) {
          bestScore = sc;
          best = item;
        }
      }
      if (!best) return false;
      const art =
        typeof best.artworkUrl100 === "string"
          ? best.artworkUrl100.replace("100x100bb", "600x600bb")
          : null;
      const yr = typeof best.releaseDate === "string" ? Number(best.releaseDate.slice(0, 4)) || null : null;
      const gn = typeof best.primaryGenreName === "string" ? best.primaryGenreName : null;
      if (!art) return false;

      for (const t of siblings) {
        if (!t.artwork_url) t.artwork_url = art;
        if (!t.release_year && yr) t.release_year = yr;
        if (t.genre === "Unknown" && gn) t.genre = gn;
        t.enriched = true;
        t.not_found = false;
      }
      this.snapshot.last_source = "itunes";
      return true;
    } catch {
      return false;
    }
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
      const playCounts = new Map<string, number>();
      const albumPlays = new Map<string, number>();
      for (const e of serverlessDb.events) {
        playCounts.set(e.track_key, (playCounts.get(e.track_key) || 0) + 1);
        if (e.album_group_key) {
          albumPlays.set(e.album_group_key, (albumPlays.get(e.album_group_key) || 0) + 1);
        }
      }

      const allTracks = Object.values(serverlessDb.tracks);

      // STAGE 0 (Turbo R2 Sweep): If Cloudflare R2 is active, check R2 in 16x parallel first (near-instant!)
      if (sharedCacheClient.isActive() && this.running && !signal.aborted) {
        const byAlbum = new Map<string, StoredTrackMeta[]>();
        for (const t of allTracks) {
          if (t.album_group_key) {
            const arr = byAlbum.get(t.album_group_key) || [];
            arr.push(t);
            byAlbum.set(t.album_group_key, arr);
          }
        }
        const seenR2Albums = new Set<string>();
        const needR2 = allTracks
          .filter((t) => !t.artwork_url && !t.not_found)
          .sort((a, b) => (playCounts.get(b.track_key) || 0) - (playCounts.get(a.track_key) || 0))
          .filter((t) => {
            if (!t.album_group_key) return true;
            if (seenR2Albums.has(t.album_group_key)) return false;
            seenR2Albums.add(t.album_group_key);
            return true;
          })
          .slice(0, 80);
        let r2Idx = 0;
        let r2ConsecutiveMisses = 0;
        let r2AbortedEmpty = false;
        const R2_CONCURRENCY = 4;
        const runR2Worker = async () => {
          while (
            this.running &&
            !signal.aborted &&
            !r2AbortedEmpty &&
            !sharedCacheClient.isPrefixLikelyEmpty("tracks") &&
            r2Idx < needR2.length
          ) {
            const tr = needR2[r2Idx++];
            if (tr.artwork_url) continue;
            const ck = await sharedCacheClient.trackAssetKey(tr.artist_name, tr.song_name);
            const cached = await sharedCacheClient.getJson<Record<string, any>>("tracks", ck);
            if (cached && cached.artwork_url) {
              r2ConsecutiveMisses = 0;
              tr.artwork_url = String(cached.artwork_url);
              if (cached.preview_url) tr.preview_url = String(cached.preview_url);
              if (cached.video_id && !tr.youtube_video_id) tr.youtube_video_id = String(cached.video_id);
              if (cached.release_year && !tr.release_year) tr.release_year = Number(cached.release_year);
              if (cached.genre && tr.genre === "Unknown") tr.genre = String(cached.genre);
              tr.enriched = true;
              tr.not_found = false;
              this.snapshot.r2_hits = (this.snapshot.r2_hits ?? 0) + 1;
              this.snapshot.last_source = "r2";
              if (tr.album_group_key) {
                for (const sib of byAlbum.get(tr.album_group_key) || []) {
                  if (!sib.artwork_url) sib.artwork_url = tr.artwork_url;
                  if (!sib.release_year && tr.release_year) sib.release_year = tr.release_year;
                  if (sib.genre === "Unknown" && tr.genre !== "Unknown") sib.genre = tr.genre;
                }
              }
              if (r2Idx % 10 === 0) {
                this.snapshot.current_track = `Cache R2 (${r2Idx}/${needR2.length})…`;
                this.getSnapshot();
                this.emit();
              }
            } else {
              r2ConsecutiveMisses += 1;
              if (
                sharedCacheClient.isPrefixLikelyEmpty("tracks") ||
                r2ConsecutiveMisses >= 15
              ) {
                r2AbortedEmpty = true;
                break;
              }
            }
          }
        };
        await Promise.all(Array.from({ length: R2_CONCURRENCY }, () => runR2Worker()));
        this.getSnapshot();
        this.emit();
        serverlessDb.schedulePersist();
      }

      // STAGE 1: Batch Apple ID lookup (100 IDs/request -> ~2,500 tracks in seconds!)
      await this.runBatchAppleIdLookup(allTracks, signal);

      // STAGE 1.5: Artist-catalog turbo sweep (1 request = up to 200 songs with real album, genre & cover!)
      if (this.running && !signal.aborted) {
        await this.runArtistCatalogSweep(allTracks, playCounts, signal);
      }

      // Launch MusicBrainz Geo in background (non-blocking! never stalls album/track covers)
      const geoPromise =
        this.running && !signal.aborted
          ? this.enrichTopArtistsGeo(35, signal).catch(() => 0)
          : Promise.resolve(0);

      // STAGE 2: Album-level parallel enrichment (6 concurrent workers, 1 request per album!)
      if (this.running && !signal.aborted) {
        const albumGroups = new Map<string, StoredTrackMeta[]>();
        for (const t of allTracks) {
          if (!t.album_group_key || t.artwork_url) continue;
          const arr = albumGroups.get(t.album_group_key) || [];
          arr.push(t);
          albumGroups.set(t.album_group_key, arr);
        }
        const sortedAlbums = Array.from(albumGroups.entries())
          .sort((a, b) => (albumPlays.get(b[0]) || 0) - (albumPlays.get(a[0]) || 0));

        let albIdx = 0;
        const ALB_CONCURRENCY = 6;
        const runAlbumWorker = async () => {
          while (this.running && !signal.aborted && albIdx < sortedAlbums.length) {
            const cur = sortedAlbums[albIdx++];
            const [albKey, siblings] = cur;
            const rep = siblings[0];
            this.snapshot.current_track = `Album : ${rep.artist_name} — ${rep.album_name}`;
            const ok = await this.enrichAlbumBatch(albKey, rep.album_name, rep.artist_name, siblings, signal);
            this.getSnapshot();
            this.emit();
            await new Promise((r) => setTimeout(r, ok ? 80 : 160));
          }
        };
        await Promise.all(Array.from({ length: ALB_CONCURRENCY }, () => runAlbumWorker()));
        serverlessDb.schedulePersist();
      }

      // STAGE 3: Remaining tracks (singles / albums missed by Stage 2) with 5 concurrent workers
      if (this.running && !signal.aborted) {
        const pending = allTracks
          .filter((t) => !t.artwork_url && !t.not_found)
          .sort((a, b) => (playCounts.get(b.track_key) || 0) - (playCounts.get(a.track_key) || 0));

        let trIdx = 0;
        const TR_CONCURRENCY = 8;
        const runTrackWorker = async () => {
          let errs = 0;
          while (this.running && !signal.aborted && trIdx < pending.length) {
            const track = pending[trIdx++];
            if (track.artwork_url) continue;
            this.snapshot.current_track = `${track.artist_name} — ${track.song_name}`;
            const ok = await this.enrichSingleTrack(track, signal);
            this.getSnapshot();
            this.emit();
            if (this.snapshot.last_source === "r2") {
              errs = 0;
            } else if (ok) {
              errs = 0;
              await new Promise((r) => setTimeout(r, 50));
            } else {
              errs += 1;
              const backoff = Math.min(2500, 250 * Math.pow(2, Math.min(3, errs - 1)));
              await new Promise((r) => setTimeout(r, backoff));
            }
          }
        };
        await Promise.all(Array.from({ length: TR_CONCURRENCY }, () => runTrackWorker()));
      }

      await geoPromise;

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

  /** Resolves country & city of top artists via CORS-native MusicBrainz WS/2 for AtlasPage. */
  async enrichTopArtistsGeo(limit = 35, signal?: AbortSignal): Promise<number> {
    const artistPlays = new Map<string, { name: string; plays: number; tracks: StoredTrackMeta[] }>();
    const playCountByTrack = new Map<string, number>();
    for (const e of serverlessDb.events) {
      playCountByTrack.set(e.track_key, (playCountByTrack.get(e.track_key) || 0) + 1);
    }
    for (const t of Object.values(serverlessDb.tracks)) {
      if (!t.artist_group_key || t.artist_name === "Artiste inconnu") continue;
      const cur = artistPlays.get(t.artist_group_key) || { name: t.artist_name, plays: 0, tracks: [] };
      cur.plays += playCountByTrack.get(t.track_key) || 0;
      cur.tracks.push(t);
      artistPlays.set(t.artist_group_key, cur);
    }
    const topArtists = Array.from(artistPlays.values())
      .filter((a) => !a.tracks.some((t) => t.lat != null && t.lng != null))
      .sort((a, b) => b.plays - a.plays)
      .slice(0, limit);

    let resolved = 0;
    for (const art of topArtists) {
      if (signal?.aborted) break;
      try {
        const q = encodeURIComponent(`artist:"${art.name}"`);
        const url = `https://musicbrainz.org/ws/2/artist/?query=${q}&fmt=json&limit=1`;
        let res = await this.nativeFetch(url, { signal });
        if (res.status === 503) {
          // MusicBrainz strict 1 req/sec rate limit -> back off and retry once
          await new Promise((r) => setTimeout(r, 2200));
          if (signal?.aborted) break;
          res = await this.nativeFetch(url, { signal });
        }
        if (res.ok) {
          const data = await res.json();
          const mb = Array.isArray(data?.artists) ? data.artists[0] : null;
          const iso = String(mb?.country || mb?.area?.["iso-3166-1-codes"]?.[0] || "").toUpperCase();
          const geo = COUNTRY_GEO[iso];
          if (geo) {
            const [countryName, baseLat, baseLng] = geo;
            const city = String(mb?.["begin-area"]?.name || mb?.area?.name || countryName);
            // Small deterministic jitter per artist so markers in the same country don't stack identically
            let h = 0;
            for (let i = 0; i < art.name.length; i++) h = (h * 31 + art.name.charCodeAt(i)) | 0;
            const lat = Math.round((baseLat + (((h % 100) / 100) - 0.5) * 2.2) * 1000) / 1000;
            const lng = Math.round((baseLng + ((((h >> 7) % 100) / 100) - 0.5) * 3.0) * 1000) / 1000;
            for (const tr of art.tracks) {
              tr.country_iso = iso;
              tr.country_name = countryName;
              tr.city = city;
              tr.lat = lat;
              tr.lng = lng;
            }
            resolved += 1;
          }
        }
      } catch {
        // ignore network errors
      }
      // Respect MusicBrainz strict 1 req/sec public limit (prevents HTTP 503)
      await new Promise((r) => setTimeout(r, 1150));
    }
    if (resolved > 0) serverlessDb.schedulePersist();
    return resolved;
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
