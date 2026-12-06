/**
 * IndexedDB + in-memory persistence layer for 100% browser-only AMDataWrap.
 * Stores profiles, sources, normalized play events, track metadata, and vinyl pressings.
 */

export interface StoredProfile {
  id: number;
  name: string;
  kind: "standard" | "merged";
  merged_profile_ids: number[];
  is_active: boolean;
  created_at: string;
}

export interface StoredSource {
  id: number;
  profile_id: number;
  source_provider: string;
  filename: string | null;
  events_count: number;
  imported_at: string;
}

export interface StoredPlayEvent {
  id: number;
  profile_id: number;
  source_id: number;
  source_provider: string;
  started_at_local: string; // ISO-like YYYY-MM-DDTHH:MM:SS
  date: string; // YYYY-MM-DD
  month: string; // YYYY-MM
  year: number;
  hour: number; // 0..23
  dow: number; // 0=Mon..6=Sun
  play_duration_ms: number;
  media_duration_ms: number;
  completion_ratio: number;
  end_reason_type: string | null;
  device_label: string | null;
  container_type: string | null;
  playlist_name: string | null;
  offline: boolean;
  incognito: boolean;
  shuffle: boolean;
  audio_quality: string | null;
  session_id: number;
  track_key: string;
  song_name: string;
  artist_name: string;
  artist_group_key: string;
  album_name: string;
  album_group_key: string;
  genre: string;
  release_year: number | null;
}

export interface StoredTrackMeta {
  track_key: string;
  song_name: string;
  artist_name: string;
  artist_group_key: string;
  album_name: string;
  album_group_key: string;
  genre: string;
  release_year: number | null;
  duration_ms: number;
  artwork_url: string | null;
  preview_url: string | null;
  youtube_video_id?: string | null;
  isrc?: string | null;
  apple_song_id?: string | null;
  bpm: number | null;
  musical_key: string | null;
  country_iso: string | null;
  country_name: string | null;
  city: string | null;
  lat: number | null;
  lng: number | null;
  enriched: boolean;
  not_found?: boolean;
}

export interface StoredLyricEvent {
  profile_id: number;
  date: string;
  month: string;
  year: number;
  track_key: string;
  song_name: string;
  artist_name: string;
  album_name: string;
  display_type: string;
  display_language: string;
}

export interface StoredVinylPressing {
  album_key: string;
  label_name: string;
  catalog_number: string;
  country: string;
  disc_count: number;
  vinyl_color_hex: string;
  has_real_pressing: boolean;
  back_cover_url: string | null;
  medium_label_url: string | null;
  sides?: Array<{
    side: string;
    total_duration_ms: number;
    tracks: Array<{
      number: string;
      title: string;
      artist_name?: string | null;
      track_key?: string;
      duration_ms: number;
      plays?: number;
      preview_url?: string | null;
    }>;
  }>;
}

interface PersistedSnapshot {
  version: number;
  nextProfileId: number;
  nextSourceId: number;
  nextEventId: number;
  profiles: StoredProfile[];
  sources: StoredSource[];
  events: StoredPlayEvent[];
  lyricEvents: StoredLyricEvent[];
  tracks: Record<string, StoredTrackMeta>;
  pressings: Record<string, StoredVinylPressing>;
}

const DB_NAME = "amdatawrap_v4_serverless";
const DB_VERSION = 1;
const STORE_NAME = "snapshot";
const SNAPSHOT_KEY = "main";

const EDITION_PATTERNS = [
  /\s*[\(\[]\s*(?:(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?|deluxe(?:\s+edition)?|expanded(?:\s+edition)?|special\s+edition|anniversary\s+edition|bonus\s+track(?:s)?(?:\s+version)?|super\s+deluxe|explicit|clean|radio\s+edit|album\s+version|single\s+version|original\s+mix|mono|stereo)\s*[\)\]]/gi,
  /\s*-\s*(?:single|ep|remastered(?:\s+\d{4})?|deluxe(?:\s+edition)?)$/gi,
];
const FEAT_RE = /(?:\s+[\(\[]?\s*|\s*[\(\[]\s*)\b(?:feat\.?|ft\.?|featuring|with)\s+[^\)\]]+[\)\]]?/gi;

export function primaryArtistName(artist: string): string {
  if (!artist) return "";
  return artist.normalize("NFKC").replace(FEAT_RE, "").trim();
}

export function cleanGroupKey(raw: string, stripFeat = false): string {
  if (!raw) return "";
  let s = raw
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[\u2019\u2018]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, "-");
  for (const rx of EDITION_PATTERNS) {
    s = s.replace(rx, "");
  }
  if (stripFeat) {
    s = s.replace(FEAT_RE, "");
  }
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function normalizeKey(raw: string): string {
  return cleanGroupKey(raw, true);
}

export function makeTrackKey(artist: string, song: string, album = ""): string {
  const s = cleanGroupKey(song, false) || "unknown";
  const al = cleanGroupKey(album, false);
  if (al) return `${s}||${al}`;
  const a = cleanGroupKey(artist, true);
  return a ? `${a}||${s}` : s;
}

export function makeAlbumKey(_artist: string, album: string): string {
  const al = cleanGroupKey(album, false);
  return al;
}

export class ServerlessDatabase {
  private loadPromise: Promise<void> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private state: PersistedSnapshot = {
    version: 1,
    nextProfileId: 1,
    nextSourceId: 1,
    nextEventId: 1,
    profiles: [],
    sources: [],
    events: [],
    lyricEvents: [],
    tracks: {},
    pressings: {},
  };

  private openIdb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === "undefined") return Promise.resolve(null);
    return new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async ensureLoaded(): Promise<void> {
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = (async () => {
      const db = await this.openIdb();
      if (!db) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, "readonly");
          const store = tx.objectStore(STORE_NAME);
          const req = store.get(SNAPSHOT_KEY);
          req.onsuccess = () => {
            if (req.result && typeof req.result === "object") {
              this.state = { ...this.state, ...(req.result as PersistedSnapshot) };
              // Auto-migrate legacy artist::album keys from v1 snapshots so albums group cleanly
              let migrated = false;
              for (const ev of this.state.events) {
                if (ev.album_group_key && ev.album_group_key.includes("::")) {
                  ev.album_group_key = makeAlbumKey(ev.artist_name, ev.album_name);
                  migrated = true;
                }
              }
              for (const t of Object.values(this.state.tracks)) {
                if (t.album_group_key && t.album_group_key.includes("::")) {
                  t.album_group_key = makeAlbumKey(t.artist_name, t.album_name);
                  migrated = true;
                }
              }
              if (migrated) this.schedulePersist();
            }
            resolve();
          };
          req.onerror = () => resolve();
        } catch {
          resolve();
        }
      });
    })();
    return this.loadPromise;
  }

  /** Simulates a cold page reload by clearing in-memory cache so next ensureLoaded() reads from IndexedDB. */
  unloadMemoryCacheForTest(): void {
    this.loadPromise = null;
    this.state = {
      version: 1,
      nextProfileId: 1,
      nextSourceId: 1,
      nextEventId: 1,
      profiles: [],
      sources: [],
      events: [],
      lyricEvents: [],
      tracks: {},
      pressings: {},
    };
  }

  async persistNow(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const db = await this.openIdb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).put(this.state, SNAPSHOT_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  schedulePersist(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      void this.persistNow();
    }, 250);
  }

  async resetAll(): Promise<void> {
    this.state = {
      version: 1,
      nextProfileId: 1,
      nextSourceId: 1,
      nextEventId: 1,
      profiles: [],
      sources: [],
      events: [],
      lyricEvents: [],
      tracks: {},
      pressings: {},
    };
    this.loadPromise = Promise.resolve();
    await this.persistNow();
  }

  get profiles(): StoredProfile[] {
    return this.state.profiles;
  }

  get sources(): StoredSource[] {
    return this.state.sources;
  }

  get events(): StoredPlayEvent[] {
    return this.state.events;
  }

  get lyricEvents(): StoredLyricEvent[] {
    return this.state.lyricEvents;
  }

  get tracks(): Record<string, StoredTrackMeta> {
    return this.state.tracks;
  }

  get pressings(): Record<string, StoredVinylPressing> {
    return this.state.pressings;
  }

  getActiveProfile(): StoredProfile | null {
    return this.state.profiles.find((p) => p.is_active) || this.state.profiles[0] || null;
  }

  resolveProfileIds(profileId?: number | null): number[] {
    const target =
      profileId != null
        ? this.state.profiles.find((p) => p.id === profileId)
        : this.getActiveProfile();
    if (!target) return [];
    if (target.kind === "merged" && target.merged_profile_ids.length > 0) {
      return target.merged_profile_ids;
    }
    return [target.id];
  }

  createProfile(name: string, kind: "standard" | "merged" = "standard", mergedIds: number[] = []): StoredProfile {
    const id = this.state.nextProfileId++;
    const isFirst = this.state.profiles.length === 0;
    const profile: StoredProfile = {
      id,
      name: name.trim() || `Profil ${id}`,
      kind,
      merged_profile_ids: kind === "merged" ? mergedIds : [],
      is_active: isFirst,
      created_at: new Date().toISOString(),
    };
    this.state.profiles.push(profile);
    this.schedulePersist();
    return profile;
  }

  activateProfile(profileId: number): StoredProfile | null {
    const target = this.state.profiles.find((p) => p.id === profileId);
    if (!target) return null;
    for (const p of this.state.profiles) {
      p.is_active = p.id === profileId;
    }
    this.schedulePersist();
    return target;
  }

  renameProfile(profileId: number, name: string): StoredProfile | null {
    const target = this.state.profiles.find((p) => p.id === profileId);
    if (!target) return null;
    target.name = name.trim() || target.name;
    this.schedulePersist();
    return target;
  }

  deleteProfile(profileId: number): boolean {
    const idx = this.state.profiles.findIndex((p) => p.id === profileId);
    if (idx < 0) return false;
    const wasActive = this.state.profiles[idx].is_active;
    this.state.profiles.splice(idx, 1);
    this.state.sources = this.state.sources.filter((s) => s.profile_id !== profileId);
    this.state.events = this.state.events.filter((e) => e.profile_id !== profileId);
    if (wasActive && this.state.profiles.length > 0) {
      this.state.profiles[0].is_active = true;
    }
    this.schedulePersist();
    return true;
  }

  deleteSource(profileId: number, sourceId: number): boolean {
    const before = this.state.sources.length;
    this.state.sources = this.state.sources.filter(
      (s) => !(s.id === sourceId && s.profile_id === profileId)
    );
    if (this.state.sources.length === before) return false;
    this.state.events = this.state.events.filter(
      (e) => !(e.source_id === sourceId && e.profile_id === profileId)
    );
    this.schedulePersist();
    return true;
  }

  addImportedBatch(params: {
    profileId: number;
    provider: string;
    filename: string | null;
    events: Array<Omit<StoredPlayEvent, "id" | "profile_id" | "source_id" | "session_id">>;
    tracks?: Record<string, Partial<StoredTrackMeta>>;
    lyricEvents?: Array<Omit<StoredLyricEvent, "profile_id">>;
  }): { source: StoredSource; inserted: number; skipped_duplicates: number } {
    const existingKeys = new Set<string>();
    for (const e of this.state.events) {
      if (e.profile_id === params.profileId) {
        existingKeys.add(`${e.started_at_local}|${e.track_key}`);
      }
    }

    const sorted = [...params.events].sort((a, b) =>
      a.started_at_local.localeCompare(b.started_at_local)
    );
    const uniqueToInsert: Array<Omit<StoredPlayEvent, "id" | "profile_id" | "source_id" | "session_id">> = [];
    let skipped_duplicates = 0;
    for (const raw of sorted) {
      const sig = `${raw.started_at_local}|${raw.track_key}`;
      if (existingKeys.has(sig)) {
        skipped_duplicates += 1;
        continue;
      }
      existingKeys.add(sig);
      uniqueToInsert.push(raw);
    }

    const source: StoredSource = {
      id: this.state.nextSourceId++,
      profile_id: params.profileId,
      source_provider: params.provider,
      filename: params.filename,
      events_count: uniqueToInsert.length,
      imported_at: new Date().toISOString(),
    };
    this.state.sources.push(source);

    for (const raw of uniqueToInsert) {
      const ev: StoredPlayEvent = {
        ...raw,
        id: this.state.nextEventId++,
        profile_id: params.profileId,
        source_id: source.id,
        session_id: 0,
      };
      this.state.events.push(ev);

      const extra = params.tracks?.[ev.track_key];
      if (!this.state.tracks[ev.track_key]) {
        this.state.tracks[ev.track_key] = {
          track_key: ev.track_key,
          song_name: ev.song_name,
          artist_name: ev.artist_name,
          artist_group_key: ev.artist_group_key,
          album_name: ev.album_name,
          album_group_key: ev.album_group_key,
          genre: ev.genre || "Unknown",
          release_year: ev.release_year,
          duration_ms: ev.media_duration_ms || 210_000,
          artwork_url: extra?.artwork_url ?? null,
          preview_url: extra?.preview_url ?? null,
          youtube_video_id: extra?.youtube_video_id ?? null,
          isrc: extra?.isrc ?? null,
          apple_song_id: extra?.apple_song_id ?? null,
          bpm: extra?.bpm ?? null,
          musical_key: extra?.musical_key ?? null,
          country_iso: extra?.country_iso ?? null,
          country_name: extra?.country_name ?? null,
          city: extra?.city ?? null,
          lat: extra?.lat ?? null,
          lng: extra?.lng ?? null,
          enriched: Boolean(extra?.artwork_url),
        };
      } else {
        const cur = this.state.tracks[ev.track_key];
        if ((!cur.artist_name || cur.artist_name === "Artiste inconnu") && ev.artist_name && ev.artist_name !== "Artiste inconnu") {
          cur.artist_name = ev.artist_name;
          cur.artist_group_key = ev.artist_group_key;
        }
        if ((!cur.genre || cur.genre === "Unknown") && ev.genre && ev.genre !== "Unknown") cur.genre = ev.genre;
        if (!cur.release_year && ev.release_year) cur.release_year = ev.release_year;
        if (extra) {
          if (!cur.youtube_video_id && extra.youtube_video_id) cur.youtube_video_id = extra.youtube_video_id;
          if (!cur.isrc && extra.isrc) cur.isrc = extra.isrc;
          if (!cur.apple_song_id && extra.apple_song_id) cur.apple_song_id = extra.apple_song_id;
          if (!cur.artwork_url && extra.artwork_url) cur.artwork_url = extra.artwork_url;
          if (!cur.preview_url && extra.preview_url) cur.preview_url = extra.preview_url;
        }
      }
    }

    // Recompute sessions chronologically across ALL events of this profile (30-min gap, matching backend)
    const profileEvents = this.state.events
      .filter((e) => e.profile_id === params.profileId)
      .sort((a, b) => a.started_at_local.localeCompare(b.started_at_local));
    let sessionId = 1;
    let prevTs = 0;
    for (const ev of profileEvents) {
      const ts = Date.parse(`${ev.started_at_local}Z`) || 0;
      if (prevTs > 0 && ts - prevTs > 30 * 60 * 1000) {
        sessionId += 1;
      }
      prevTs = ts;
      ev.session_id = sessionId;
    }

    if (params.lyricEvents && params.lyricEvents.length > 0) {
      for (const le of params.lyricEvents) {
        this.state.lyricEvents.push({ ...le, profile_id: params.profileId });
      }
    }

    this.schedulePersist();
    return { source, inserted: uniqueToInsert.length, skipped_duplicates };
  }

  recordScrobble(input: {
    song_name: string;
    artist_name: string;
    album_name?: string;
    play_duration_ms?: number;
    media_duration_ms?: number;
    provider?: string;
  }): StoredPlayEvent | null {
    const profile = this.getActiveProfile() || this.createProfile("Écoutes Live");
    const now = new Date();
    const iso = now.toISOString().slice(0, 19);
    const jsDow = now.getUTCDay();
    const artist = (input.artist_name || "Artiste inconnu").trim();
    const song = (input.song_name || "").trim();
    if (!song) return null;
    const album = (input.album_name || song).trim();
    const playMs = Math.max(30_000, Math.round(input.play_duration_ms || 180_000));
    const mediaMs = Math.max(playMs, Math.round(input.media_duration_ms || playMs));
    const tk = makeTrackKey(artist, song, album);
    const maxSess = this.state.events.reduce((m, e) => (e.session_id > m ? e.session_id : m), 0) + 1;
    const ev: StoredPlayEvent = {
      id: this.state.nextEventId++,
      profile_id: profile.id,
      source_id: 0,
      source_provider: input.provider || "youtube_iframe",
      started_at_local: iso,
      date: iso.slice(0, 10),
      month: iso.slice(0, 7),
      year: now.getUTCFullYear(),
      hour: now.getUTCHours(),
      dow: jsDow === 0 ? 6 : jsDow - 1,
      play_duration_ms: playMs,
      media_duration_ms: mediaMs,
      completion_ratio: Math.min(1, playMs / Math.max(1, mediaMs)),
      end_reason_type: "NATURAL_END_OF_TRACK",
      device_label: "Browser Vinyl Studio",
      container_type: "Album",
      playlist_name: null,
      offline: false,
      incognito: false,
      shuffle: false,
      audio_quality: "Streaming",
      session_id: maxSess,
      track_key: tk,
      song_name: song,
      artist_name: artist,
      artist_group_key: normalizeKey(artist) || "unknown",
      album_name: album,
      album_group_key: makeAlbumKey(artist, album),
      genre: this.state.tracks[tk]?.genre || "Unknown",
      release_year: this.state.tracks[tk]?.release_year ?? null,
    };
    this.state.events.push(ev);
    this.schedulePersist();
    return ev;
  }

  exportProfileBackup(profileId: number): Record<string, unknown> | null {
    const profile = this.state.profiles.find((p) => p.id === profileId);
    if (!profile) return null;
    const pids = new Set(this.resolveProfileIds(profileId));
    const events = this.state.events.filter((e) => pids.has(e.profile_id));
    const sources = this.state.sources.filter((s) => pids.has(s.profile_id));
    const trackKeys = new Set(events.map((e) => e.track_key));
    const tracks: Record<string, StoredTrackMeta> = {};
    for (const k of trackKeys) {
      if (this.state.tracks[k]) tracks[k] = this.state.tracks[k];
    }
    return {
      format: "amdatawrap-backup-v4",
      exported_at: new Date().toISOString(),
      profile,
      sources,
      events,
      tracks,
    };
  }

  /** Generates a rich multi-year demo dataset so users can test the app with 1 click. */
  loadDemoDataset(): StoredProfile {
    const existingDemo = this.state.profiles.find((p) => p.name === "Démo Vinyle");
    const isBackfill = Boolean(existingDemo);
    const profile = existingDemo || this.createProfile("Démo Vinyle", "standard");
    this.activateProfile(profile.id);

    const catalog = [
      {
        artist: "Daft Punk",
        album: "Random Access Memories",
        genre: "Electronic",
        year: 2013,
        country_iso: "FR",
        country_name: "France",
        city: "Paris",
        lat: 48.8566,
        lng: 2.3522,
        bpm: 116,
        key: "F# minor",
        artwork_url: "https://coverartarchive.org/release-group/aa997ea0-2936-40bd-884d-3af8a0e064dc/front-500",
        label: "Columbia",
        catalog: "88883716861",
        disc_count: 2,
        vinyl_color: "#141414",
        songs: [
          ["Give Life Back to Music", 275000, "IluRBvnYMoY"],
          ["Instant Crush", 337000, "a5uQMwRMHcs"],
          ["Get Lucky", 369000, "5NV6Rdv1a3I"],
          ["Touch", 498000, "0Gkhol2Q1og"],
          ["Contact", 381000, "JIOCc0tfoqA"],
        ],
      },
      {
        artist: "Pink Floyd",
        album: "The Dark Side of the Moon",
        genre: "Rock",
        year: 1973,
        country_iso: "GB",
        country_name: "United Kingdom",
        city: "London",
        lat: 51.5074,
        lng: -0.1278,
        bpm: 120,
        key: "E minor",
        artwork_url: "https://coverartarchive.org/release-group/f5093c06-23e3-404f-aeaa-40f72885ee3a/front-500",
        label: "Harvest",
        catalog: "SHVL 804",
        disc_count: 1,
        vinyl_color: "#141414",
        songs: [
          ["Breathe (In the Air)", 163000, "mrojrDCI02k"],
          ["Time", 413000, "JwYX52BP2Sk"],
          ["Money", 382000, "-0kcet4aPpQ"],
          ["Us and Them", 469000, "nDbeqj-1XOo"],
        ],
      },
      {
        artist: "Kendrick Lamar",
        album: "good kid, m.A.A.d city",
        genre: "Hip-Hop/Rap",
        year: 2012,
        country_iso: "US",
        country_name: "United States",
        city: "Compton",
        lat: 33.8958,
        lng: -118.2201,
        bpm: 94,
        key: "C minor",
        artwork_url: "https://coverartarchive.org/release-group/499c19c8-0dab-4824-884b-6191d145e95b/front-500",
        label: "Top Dawg / Interscope",
        catalog: "B0017534-01",
        disc_count: 2,
        vinyl_color: "#b8452a",
        songs: [
          ["Bitch, Don't Kill My Vibe", 310000, "GF8aaTu2kg0"],
          ["Money Trees", 386000, "smqhSl0u_sI"],
          ["Swimming Pools (Drank)", 313000, "B5YNiCfWC3A"],
          ["m.A.A.d city", 350000, "10yrPDf92hY"],
        ],
      },
      {
        artist: "Stromae",
        album: "Racine Carrée",
        genre: "Pop",
        year: 2013,
        country_iso: "BE",
        country_name: "Belgium",
        city: "Brussels",
        lat: 50.8503,
        lng: 4.3517,
        bpm: 124,
        key: "A minor",
        artwork_url: "https://coverartarchive.org/release-group/d079dc50-fa9b-4a88-90f4-5e8723accd75/front-500",
        label: "Mosaert",
        catalog: "374 887-6",
        disc_count: 2,
        vinyl_color: "#c9963b",
        songs: [
          ["Ta fête", 176000, "ublchJYzhao"],
          ["Papaoutai", 232000, "oiKj0Z_Xnjc"],
          ["Formidable", 213000, "S_xH7noaqTA"],
          ["Tous les mêmes", 213000, "CAMWdvo71ls"],
        ],
      },
      {
        artist: "Miles Davis",
        album: "Kind of Blue",
        genre: "Jazz",
        year: 1959,
        country_iso: "US",
        country_name: "United States",
        city: "New York",
        lat: 40.7128,
        lng: -74.006,
        bpm: 136,
        key: "D minor",
        artwork_url: "https://coverartarchive.org/release-group/8e8a594f-2175-38c7-a871-abb68ec363e7/front-500",
        label: "Columbia",
        catalog: "CL 1355",
        disc_count: 1,
        vinyl_color: "#1e3a5f",
        songs: [
          ["So What", 562000, "ylXk1LBvIqU"],
          ["Freddie Freeloader", 589000, "RPfFhfSuUZ4"],
          ["Blue in Green", 337000, "TLDflhhdPCg"],
        ],
      },
      {
        artist: "Tame Impala",
        album: "Currents",
        genre: "Alternative",
        year: 2015,
        country_iso: "AU",
        country_name: "Australia",
        city: "Perth",
        lat: -31.9505,
        lng: 115.8605,
        bpm: 125,
        key: "G major",
        artwork_url: "https://coverartarchive.org/release-group/08aa7a6c-3e43-4459-87b2-e47faf3a088a/front-500",
        label: "Modular / Interscope",
        catalog: "B0023338-01",
        disc_count: 2,
        vinyl_color: "#5b2a4a",
        songs: [
          ["Let It Happen", 467000, "pFptt7Cargc"],
          ["The Less I Know The Better", 216000, "2SUwOgmvzK4"],
          ["Eventually", 319000, "GHe8SrK6WWc"],
          ["New Person, Same Old Mistakes", 363000, "_9bw_TBtt4g"],
        ],
      },
    ] as const;

    const devices = ["iPhone 15 Pro", "MacBook Pro", "AirPods Pro", "HomePod"];
    const containers = ["Album", "Library", "Playlist", "Radio"];
    const events: Array<Omit<StoredPlayEvent, "id" | "profile_id" | "source_id" | "session_id">> = [];
    const tracks: Record<string, Partial<StoredTrackMeta>> = {};

    // Preload real vinyl pressing metadata for every demo album
    for (const entry of catalog) {
      const aKey = makeAlbumKey(entry.artist, entry.album);
      this.state.pressings[aKey] = {
        album_key: aKey,
        label_name: entry.label,
        catalog_number: entry.catalog,
        country: entry.country_iso,
        disc_count: entry.disc_count,
        vinyl_color_hex: entry.vinyl_color,
        has_real_pressing: true,
        back_cover_url: null,
        medium_label_url: null,
      };
      if (isBackfill) {
        for (const [songName, , videoId] of entry.songs) {
          const tk = makeTrackKey(entry.artist, songName, entry.album);
          if (this.state.tracks[tk]) {
            this.state.tracks[tk].artwork_url = entry.artwork_url;
            this.state.tracks[tk].youtube_video_id = videoId;
            this.state.tracks[tk].enriched = true;
          }
        }
      }
    }

    if (isBackfill) {
      this.schedulePersist();
      return profile;
    }

    // Deterministic pseudo-random generator for reproducible demo data
    let seed = 421337;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const startMs = Date.UTC(2023, 0, 1, 9, 0, 0);
    const totalDays = 720;

    for (let d = 0; d < totalDays; d++) {
      if (rand() < 0.22) continue; // ~78% active days
      const playsToday = 2 + Math.floor(rand() * 6);
      let hour = 8 + Math.floor(rand() * 14);
      let minute = Math.floor(rand() * 50);

      for (let p = 0; p < playsToday; p++) {
        const entry = catalog[Math.floor(rand() * catalog.length)];
        const songTriple = entry.songs[Math.floor(rand() * entry.songs.length)];
        const songName = songTriple[0];
        const mediaMs = songTriple[1];
        const videoId = songTriple[2];
        const isSkip = rand() < 0.14;
        const playMs = isSkip ? Math.floor(8000 + rand() * 18000) : Math.floor(mediaMs * (0.88 + rand() * 0.12));

        const dt = new Date(startMs + d * 86_400_000);
        dt.setUTCHours(hour % 24, minute % 60, Math.floor(rand() * 59));
        minute += 4 + Math.floor(rand() * 6);
        if (minute >= 60) {
          hour += 1;
          minute -= 60;
        }

        const iso = dt.toISOString().slice(0, 19);
        const date = iso.slice(0, 10);
        const month = iso.slice(0, 7);
        const year = dt.getUTCFullYear();
        const jsDow = dt.getUTCDay(); // 0=Sun..6=Sat
        const dow = jsDow === 0 ? 6 : jsDow - 1; // 0=Mon..6=Sun

        const artistKey = normalizeKey(entry.artist);
        const albumKey = makeAlbumKey(entry.artist, entry.album);
        const trackKey = makeTrackKey(entry.artist, songName, entry.album);

        tracks[trackKey] = {
          artwork_url: entry.artwork_url,
          youtube_video_id: videoId,
          bpm: entry.bpm,
          musical_key: entry.key,
          country_iso: entry.country_iso,
          country_name: entry.country_name,
          city: entry.city,
          lat: entry.lat,
          lng: entry.lng,
          enriched: true,
        };

        events.push({
          source_provider: "apple_music",
          started_at_local: iso,
          date,
          month,
          year,
          hour: dt.getUTCHours(),
          dow,
          play_duration_ms: playMs,
          media_duration_ms: mediaMs,
          completion_ratio: Math.min(1, playMs / Math.max(1, mediaMs)),
          end_reason_type: isSkip ? "TRACK_SKIPPED_FORWARDS" : "NATURAL_END_OF_TRACK",
          device_label: devices[Math.floor(rand() * devices.length)],
          container_type: containers[Math.floor(rand() * containers.length)],
          playlist_name: null,
          offline: rand() < 0.12,
          incognito: false,
          shuffle: rand() < 0.35,
          audio_quality: "Lossless",
          track_key: trackKey,
          song_name: songName,
          artist_name: entry.artist,
          artist_group_key: artistKey,
          album_name: entry.album,
          album_group_key: albumKey,
          genre: entry.genre,
          release_year: entry.year,
        });
      }
    }

    this.addImportedBatch({
      profileId: profile.id,
      provider: "apple_music",
      filename: "demo_apple_music_2023_2024.csv",
      events,
      tracks,
    });

    return profile;
  }
}

export const serverlessDb = new ServerlessDatabase();
