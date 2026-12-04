/**
 * Complete 100% Client-Side Analytics Engine for AMDataWrap Standalone Mode.
 * Computes every endpoint matching src/api/types.ts directly in the browser.
 */

import type { ProfileCapabilities, VinylCrateAlbum, VinylDetail, VinylSide } from "../api/client";
import type {
  AlbumDetailData,
  ArtistDetailData,
  AtlasData,
  BehaviorData,
  CamelotData,
  ChronoData,
  DayDetailData,
  ErasData,
  FilterOptionsData,
  GalaxyData,
  OverviewAlbumItem,
  OverviewArtistItem,
  OverviewData,
  OverviewGenreItem,
  OverviewTrackItem,
  PersonaData,
  ScienceData,
  SearchData,
  TopsResponse,
  WrappedData,
} from "../api/types";
import { serverlessDb, type StoredPlayEvent, type StoredTrackMeta } from "./db";

const SEASON_MONTHS: Record<string, number[]> = {
  winter: [12, 1, 2],
  spring: [3, 4, 5],
  summer: [6, 7, 8],
  autumn: [9, 10, 11],
};

const CAMELOT_MAP: Record<string, { code: string; number: number; ring: string }> = {
  "C major": { code: "8B", number: 8, ring: "B" },
  "G major": { code: "9B", number: 9, ring: "B" },
  "D major": { code: "10B", number: 10, ring: "B" },
  "A major": { code: "11B", number: 11, ring: "B" },
  "E major": { code: "12B", number: 12, ring: "B" },
  "B major": { code: "1B", number: 1, ring: "B" },
  "F# major": { code: "2B", number: 2, ring: "B" },
  "Db major": { code: "3B", number: 3, ring: "B" },
  "Ab major": { code: "4B", number: 4, ring: "B" },
  "Eb major": { code: "5B", number: 5, ring: "B" },
  "Bb major": { code: "6B", number: 6, ring: "B" },
  "F major": { code: "7B", number: 7, ring: "B" },
  "A minor": { code: "8A", number: 8, ring: "A" },
  "E minor": { code: "9A", number: 9, ring: "A" },
  "B minor": { code: "10A", number: 10, ring: "A" },
  "F# minor": { code: "11A", number: 11, ring: "A" },
  "C# minor": { code: "12A", number: 12, ring: "A" },
  "Ab minor": { code: "1A", number: 1, ring: "A" },
  "Eb minor": { code: "2A", number: 2, ring: "A" },
  "Bb minor": { code: "3A", number: 3, ring: "A" },
  "F minor": { code: "4A", number: 4, ring: "A" },
  "C minor": { code: "5A", number: 5, ring: "A" },
  "G minor": { code: "6A", number: 6, ring: "A" },
  "D minor": { code: "7A", number: 7, ring: "A" },
};

const VINYL_COLORS = ["#141414", "#b8452a", "#1e3a5f", "#c9963b", "#2d4a3e", "#5b2a4a"];

function trackMeta(key: string): StoredTrackMeta | undefined {
  return serverlessDb.tracks[key];
}

function metricValue(metric: string, plays: number, totalMs: number): number {
  return metric === "plays" ? plays : totalMs;
}

export function filterEvents(params: URLSearchParams, includeSkips = false): StoredPlayEvent[] {
  const pidRaw = params.get("profile_id");
  const pids = new Set(serverlessDb.resolveProfileIds(pidRaw ? Number(pidRaw) : null));
  if (pids.size === 0) return [];

  const provider = params.get("source_provider") || "";
  const periodMode = params.get("period_mode") || "all";
  const year = params.get("year") ? Number(params.get("year")) : null;
  const month = params.get("month") || "";
  const season = (params.get("season") || "").toLowerCase();
  const dateFrom = params.get("date_from") || "";
  const dateTo = params.get("date_to") || "";
  const skipMode = includeSkips ? "all" : params.get("skip_mode") || "lastfm";
  const minSeconds = Number(params.get("min_seconds") || 30);
  const minComp = Number(params.get("min_completion_pct") || 50) / 100;
  const genre = params.get("genre") || "";
  const device = params.get("device") || "";
  const offline = params.get("offline") || "";
  const excludeIncognito = params.get("exclude_incognito") === "true";

  return serverlessDb.events.filter((e) => {
    if (!pids.has(e.profile_id)) return false;
    if (provider && provider !== "all" && e.source_provider !== provider) return false;
    if (periodMode === "year" && year && e.year !== year) return false;
    if (periodMode === "month" && month && e.month !== month) return false;
    if (periodMode === "season" && season && SEASON_MONTHS[season]) {
      const m = Number(e.month.slice(5, 7));
      if (!SEASON_MONTHS[season].includes(m)) return false;
    }
    if (periodMode === "custom") {
      if (dateFrom && e.date < dateFrom) return false;
      if (dateTo && e.date > dateTo) return false;
    }
    if (skipMode === "lastfm") {
      if (e.play_duration_ms < 30_000 && e.completion_ratio < 0.5) return false;
    } else if (skipMode === "custom") {
      if (e.play_duration_ms < minSeconds * 1000 && e.completion_ratio < minComp) return false;
    }
    const meta = trackMeta(e.track_key);
    const evGenre = meta?.genre || e.genre;
    if (genre && evGenre !== genre) return false;
    if (device && e.device_label !== device) return false;
    if (offline === "true" && !e.offline) return false;
    if (offline === "false" && e.offline) return false;
    if (excludeIncognito && e.incognito) return false;
    return true;
  });
}

export function computeFilters(params: URLSearchParams): FilterOptionsData {
  const pidRaw = params.get("profile_id");
  const pids = new Set(serverlessDb.resolveProfileIds(pidRaw ? Number(pidRaw) : null));
  const events = serverlessDb.events.filter((e) => pids.has(e.profile_id));

  const years = new Set<number>();
  const months = new Set<string>();
  const genres = new Set<string>();
  const decades = new Set<number>();
  const devices = new Set<string>();
  const containers = new Set<string>();
  const providers = new Set<string>();
  const artistMap = new Map<string, string>();

  for (const e of events) {
    years.add(e.year);
    months.add(e.month);
    const meta = trackMeta(e.track_key);
    const g = meta?.genre || e.genre;
    if (g && g !== "Unknown") genres.add(g);
    const ry = meta?.release_year ?? e.release_year;
    if (ry) decades.add(Math.floor(ry / 10) * 10);
    if (e.device_label) devices.add(e.device_label);
    if (e.container_type) containers.add(e.container_type);
    if (e.source_provider) providers.add(e.source_provider);
    if (!artistMap.has(e.artist_group_key)) artistMap.set(e.artist_group_key, e.artist_name);
  }

  return {
    years: Array.from(years).sort((a, b) => b - a),
    months: Array.from(months).sort().reverse(),
    seasons: ["winter", "spring", "summer", "autumn"],
    genres: Array.from(genres).sort(),
    decades: Array.from(decades).sort((a, b) => b - a),
    artists: Array.from(artistMap.entries())
      .map(([key, name]) => ({ key, name }))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 200),
    containers: Array.from(containers).sort(),
    features: [],
    devices: Array.from(devices).sort(),
    providers: Array.from(providers).sort(),
  };
}

export function computeCapabilities(params: URLSearchParams): ProfileCapabilities {
  const pidRaw = params.get("profile_id");
  const target =
    pidRaw != null
      ? serverlessDb.profiles.find((p) => p.id === Number(pidRaw))
      : serverlessDb.getActiveProfile();
  const pids = new Set(serverlessDb.resolveProfileIds(target?.id ?? null));
  const events = serverlessDb.events.filter((e) => pids.has(e.profile_id));
  const platforms = Array.from(new Set(events.map((e) => e.source_provider)));

  return {
    profile_id: target?.id ?? 0,
    profile_name: target?.name ?? "Aucun profil",
    profile_kind: target?.kind ?? "standard",
    platforms,
    has_exact_duration: events.some((e) => e.play_duration_ms > 0),
    estimated_duration_pct: 0,
    has_skips: events.some((e) => e.play_duration_ms < 30_000),
    has_end_reasons: events.some((e) => Boolean(e.end_reason_type)),
    has_lyrics_events: serverlessDb.lyricEvents.some((le) => pids.has(le.profile_id)),
    has_search_events: false,
    has_devices: events.some((e) => Boolean(e.device_label)),
    has_audio_quality: events.some((e) => Boolean(e.audio_quality)),
    has_incognito_flag: events.some((e) => e.incognito),
    has_shuffle_flag: events.some((e) => e.shuffle),
  };
}

function aggregateArtists(events: StoredPlayEvent[], metric: string): OverviewArtistItem[] {
  const map = new Map<
    string,
    {
      name: string;
      plays: number;
      total_ms: number;
      tracks: Set<string>;
      albums: Set<string>;
      genres: Map<string, number>;
      first: string;
      compSum: number;
      skips: number;
      artwork: string | null;
    }
  >();

  for (const e of events) {
    const meta = trackMeta(e.track_key);
    let rec = map.get(e.artist_group_key);
    if (!rec) {
      rec = {
        name: e.artist_name,
        plays: 0,
        total_ms: 0,
        tracks: new Set(),
        albums: new Set(),
        genres: new Map(),
        first: e.date,
        compSum: 0,
        skips: 0,
        artwork: meta?.artwork_url ?? null,
      };
      map.set(e.artist_group_key, rec);
    }
    rec.plays += 1;
    rec.total_ms += e.play_duration_ms;
    rec.tracks.add(e.track_key);
    rec.albums.add(e.album_group_key);
    const g = meta?.genre || e.genre || "Unknown";
    rec.genres.set(g, (rec.genres.get(g) || 0) + 1);
    if (e.date < rec.first) rec.first = e.date;
    rec.compSum += e.completion_ratio;
    if (e.play_duration_ms < 30_000) rec.skips += 1;
    if (!rec.artwork && meta?.artwork_url) rec.artwork = meta.artwork_url;
  }

  return Array.from(map.entries())
    .map(([key, r]) => {
      let topGenre = "Unknown";
      let topGenreCount = -1;
      for (const [g, c] of r.genres) {
        if (c > topGenreCount) {
          topGenreCount = c;
          topGenre = g;
        }
      }
      return {
        artist_group_key: key,
        artist_name: r.name,
        primary_genre: topGenre,
        artwork_url: r.artwork,
        plays: r.plays,
        total_ms: r.total_ms,
        unique_tracks: r.tracks.size,
        unique_albums: r.albums.size,
        first_discovered: r.first,
        avg_completion_pct: Math.round((r.compSum / Math.max(1, r.plays)) * 1000) / 10,
        skip_rate_pct: Math.round((r.skips / Math.max(1, r.plays)) * 1000) / 10,
      };
    })
    .sort((a, b) => metricValue(metric, b.plays, b.total_ms) - metricValue(metric, a.plays, a.total_ms))
    .map((item, idx) => ({ ...item, rank: idx + 1 }));
}

function aggregateAlbums(events: StoredPlayEvent[], metric: string): OverviewAlbumItem[] {
  const map = new Map<
    string,
    {
      name: string;
      artist: string;
      artistKey: string;
      year: number | null;
      artwork: string | null;
      plays: number;
      total_ms: number;
      tracks: Set<string>;
      first: string;
      compSum: number;
    }
  >();

  for (const e of events) {
    const meta = trackMeta(e.track_key);
    let rec = map.get(e.album_group_key);
    if (!rec) {
      rec = {
        name: e.album_name,
        artist: e.artist_name,
        artistKey: e.artist_group_key,
        year: meta?.release_year ?? e.release_year,
        artwork: meta?.artwork_url ?? null,
        plays: 0,
        total_ms: 0,
        tracks: new Set(),
        first: e.date,
        compSum: 0,
      };
      map.set(e.album_group_key, rec);
    }
    rec.plays += 1;
    rec.total_ms += e.play_duration_ms;
    rec.tracks.add(e.track_key);
    if (e.date < rec.first) rec.first = e.date;
    rec.compSum += e.completion_ratio;
    if (!rec.artwork && meta?.artwork_url) rec.artwork = meta.artwork_url;
    if (!rec.year && (meta?.release_year ?? e.release_year)) {
      rec.year = meta?.release_year ?? e.release_year;
    }
  }

  return Array.from(map.entries())
    .map(([key, r]) => ({
      album_group_key: key,
      album_name: r.name,
      artist_name: r.artist,
      artist_group_key: r.artistKey,
      release_year: r.year,
      artwork_url: r.artwork,
      plays: r.plays,
      total_ms: r.total_ms,
      unique_tracks: r.tracks.size,
      first_discovered: r.first,
      avg_completion_pct: Math.round((r.compSum / Math.max(1, r.plays)) * 1000) / 10,
    }))
    .sort((a, b) => metricValue(metric, b.plays, b.total_ms) - metricValue(metric, a.plays, a.total_ms))
    .map((item, idx) => ({ ...item, rank: idx + 1 }));
}

function aggregateTracks(events: StoredPlayEvent[], metric: string): OverviewTrackItem[] {
  const map = new Map<
    string,
    {
      song: string;
      artist: string;
      artistKey: string;
      album: string;
      albumKey: string;
      artwork: string | null;
      preview: string | null;
      duration: number;
      year: number | null;
      plays: number;
      total_ms: number;
      first: string;
      compSum: number;
      skips: number;
    }
  >();

  for (const e of events) {
    const meta = trackMeta(e.track_key);
    let rec = map.get(e.track_key);
    if (!rec) {
      rec = {
        song: e.song_name,
        artist: e.artist_name,
        artistKey: e.artist_group_key,
        album: e.album_name,
        albumKey: e.album_group_key,
        artwork: meta?.artwork_url ?? null,
        preview: meta?.preview_url ?? null,
        duration: meta?.duration_ms || e.media_duration_ms,
        year: meta?.release_year ?? e.release_year,
        plays: 0,
        total_ms: 0,
        first: e.date,
        compSum: 0,
        skips: 0,
      };
      map.set(e.track_key, rec);
    }
    rec.plays += 1;
    rec.total_ms += e.play_duration_ms;
    if (e.date < rec.first) rec.first = e.date;
    rec.compSum += e.completion_ratio;
    if (e.play_duration_ms < 30_000) rec.skips += 1;
  }

  return Array.from(map.entries())
    .map(([key, r]) => ({
      track_key: key,
      song_name: r.song,
      artist_name: r.artist,
      artist_group_key: r.artistKey,
      album_name: r.album,
      album_group_key: r.albumKey,
      artwork_url: r.artwork,
      preview_url: r.preview,
      duration_ms: r.duration,
      release_year: r.year,
      plays: r.plays,
      total_ms: r.total_ms,
      first_discovered: r.first,
      avg_completion_pct: Math.round((r.compSum / Math.max(1, r.plays)) * 1000) / 10,
      skip_rate_pct: Math.round((r.skips / Math.max(1, r.plays)) * 1000) / 10,
    }))
    .sort((a, b) => metricValue(metric, b.plays, b.total_ms) - metricValue(metric, a.plays, a.total_ms))
    .map((item, idx) => ({ ...item, rank: idx + 1 }));
}

function aggregateGenres(events: StoredPlayEvent[], metric: string): OverviewGenreItem[] {
  const map = new Map<
    string,
    { plays: number; total_ms: number; artists: Set<string>; tracks: Set<string>; compSum: number }
  >();
  let totalMetric = 0;

  for (const e of events) {
    const g = trackMeta(e.track_key)?.genre || e.genre || "Unknown";
    let rec = map.get(g);
    if (!rec) {
      rec = { plays: 0, total_ms: 0, artists: new Set(), tracks: new Set(), compSum: 0 };
      map.set(g, rec);
    }
    rec.plays += 1;
    rec.total_ms += e.play_duration_ms;
    rec.artists.add(e.artist_group_key);
    rec.tracks.add(e.track_key);
    rec.compSum += e.completion_ratio;
    totalMetric += metric === "plays" ? 1 : e.play_duration_ms;
  }

  return Array.from(map.entries())
    .map(([genre, r]) => {
      const val = metricValue(metric, r.plays, r.total_ms);
      return {
        genre,
        plays: r.plays,
        total_ms: r.total_ms,
        share_pct: totalMetric > 0 ? Math.round((val / totalMetric) * 1000) / 10 : 0,
        unique_artists: r.artists.size,
        unique_tracks: r.tracks.size,
        avg_completion_pct: Math.round((r.compSum / Math.max(1, r.plays)) * 1000) / 10,
      };
    })
    .sort((a, b) => metricValue(metric, b.plays, b.total_ms) - metricValue(metric, a.plays, a.total_ms))
    .map((item, idx) => ({ ...item, rank: idx + 1 }));
}

export function computeOverview(params: URLSearchParams): OverviewData {
  const events = filterEvents(params);
  const metric = params.get("metric") || "ms";
  const totalMs = events.reduce((s, e) => s + e.play_duration_ms, 0);
  const artists = aggregateArtists(events, metric);
  const albums = aggregateAlbums(events, metric);
  const tracks = aggregateTracks(events, metric);
  const genres = aggregateGenres(events, metric);

  const daysMap = new Map<string, { plays: number; total_ms: number; artists: Map<string, number> }>();
  const sessionsMap = new Map<number, { plays: number; total_ms: number; start: string }>();
  const devicesMap = new Map<string, { plays: number; total_ms: number }>();
  const containersMap = new Map<string, { plays: number; total_ms: number }>();
  const qualityMap = new Map<string, { plays: number; total_ms: number }>();

  let compSum = 0;
  let skips = 0;
  let offlinePlays = 0;
  let minDate: string | null = null;
  let maxDate: string | null = null;

  for (const e of events) {
    compSum += e.completion_ratio;
    if (e.play_duration_ms < 30_000) skips += 1;
    if (e.offline) offlinePlays += 1;
    if (!minDate || e.date < minDate) minDate = e.date;
    if (!maxDate || e.date > maxDate) maxDate = e.date;

    let d = daysMap.get(e.date);
    if (!d) {
      d = { plays: 0, total_ms: 0, artists: new Map() };
      daysMap.set(e.date, d);
    }
    d.plays += 1;
    d.total_ms += e.play_duration_ms;
    d.artists.set(e.artist_name, (d.artists.get(e.artist_name) || 0) + e.play_duration_ms);

    let ses = sessionsMap.get(e.session_id);
    if (!ses) {
      ses = { plays: 0, total_ms: 0, start: e.started_at_local };
      sessionsMap.set(e.session_id, ses);
    }
    ses.plays += 1;
    ses.total_ms += e.play_duration_ms;

    if (e.device_label) {
      const dev = devicesMap.get(e.device_label) || { plays: 0, total_ms: 0 };
      dev.plays += 1;
      dev.total_ms += e.play_duration_ms;
      devicesMap.set(e.device_label, dev);
    }
    if (e.container_type) {
      const ct = containersMap.get(e.container_type) || { plays: 0, total_ms: 0 };
      ct.plays += 1;
      ct.total_ms += e.play_duration_ms;
      containersMap.set(e.container_type, ct);
    }
    if (e.audio_quality) {
      const aq = qualityMap.get(e.audio_quality) || { plays: 0, total_ms: 0 };
      aq.plays += 1;
      aq.total_ms += e.play_duration_ms;
      qualityMap.set(e.audio_quality, aq);
    }
  }

  // Longest streak
  const sortedDates = Array.from(daysMap.keys()).sort();
  let bestStreak = 0;
  let bestStart: string | null = null;
  let bestEnd: string | null = null;
  let curStreak = 0;
  let curStart: string | null = null;
  let prevDayMs = 0;
  for (const dt of sortedDates) {
    const ms = Date.parse(`${dt}T00:00:00Z`);
    if (prevDayMs > 0 && ms - prevDayMs === 86_400_000) {
      curStreak += 1;
    } else {
      curStreak = 1;
      curStart = dt;
    }
    if (curStreak > bestStreak) {
      bestStreak = curStreak;
      bestStart = curStart;
      bestEnd = dt;
    }
    prevDayMs = ms;
  }

  // Record day
  let recordDay: { date: string; plays: number; total_ms: number; top_artist: string | null } | null = null;
  for (const [date, d] of daysMap) {
    if (!recordDay || d.total_ms > recordDay.total_ms) {
      let topA: string | null = null;
      let topAMs = -1;
      for (const [an, ams] of d.artists) {
        if (ams > topAMs) {
          topAMs = ams;
          topA = an;
        }
      }
      recordDay = { date, plays: d.plays, total_ms: d.total_ms, top_artist: topA };
    }
  }

  let longestSession: { session_id: number; plays: number; total_ms: number; start_local?: string } | null = null;
  for (const [sid, s] of sessionsMap) {
    if (!longestSession || s.total_ms > longestSession.total_ms) {
      longestSession = { session_id: sid, plays: s.plays, total_ms: s.total_ms, start_local: s.start };
    }
  }

  const activeDays = daysMap.size;
  return {
    kpis: {
      plays: events.length,
      total_ms: totalMs,
      total_hours: Math.round((totalMs / 3_600_000) * 10) / 10,
      total_days: Math.round((totalMs / 86_400_000) * 10) / 10,
      daily_avg_ms: activeDays > 0 ? Math.round(totalMs / activeDays) : 0,
      unique_artists: artists.length,
      unique_albums: albums.length,
      unique_tracks: tracks.length,
      total_sessions: sessionsMap.size,
      avg_completion_pct: events.length > 0 ? Math.round((compSum / events.length) * 1000) / 10 : 0,
      skip_rate_30s_pct: events.length > 0 ? Math.round((skips / events.length) * 1000) / 10 : 0,
      active_days: activeDays,
      offline_plays: offlinePlays,
      min_date: minDate,
      max_date: maxDate,
    },
    records: {
      longest_streak: { days: bestStreak, start: bestStart, end: bestEnd },
      record_day: recordDay,
      longest_session: longestSession,
    },
    top_artists: artists.slice(0, 12),
    top_tracks: tracks.slice(0, 12),
    top_albums: albums.slice(0, 12),
    top_genres: genres.slice(0, 12),
    breakdowns: {
      devices: Array.from(devicesMap.entries())
        .map(([label, v]) => ({ label, ...v }))
        .sort((a, b) => b.total_ms - a.total_ms),
      containers: Array.from(containersMap.entries())
        .map(([label, v]) => ({ label, ...v }))
        .sort((a, b) => b.total_ms - a.total_ms),
      audio_quality: Array.from(qualityMap.entries())
        .map(([label, v]) => ({ label, ...v }))
        .sort((a, b) => b.total_ms - a.total_ms),
    },
  };
}

export function computeTops(
  kind: "artists" | "albums" | "tracks" | "genres",
  params: URLSearchParams
): TopsResponse<any> {
  const events = filterEvents(params);
  const metric = params.get("metric") || "ms";
  const limit = Math.min(200, Math.max(1, Number(params.get("limit") || 50)));
  const offset = Math.max(0, Number(params.get("offset") || 0));

  const all =
    kind === "artists"
      ? aggregateArtists(events, metric)
      : kind === "albums"
      ? aggregateAlbums(events, metric)
      : kind === "tracks"
      ? aggregateTracks(events, metric)
      : aggregateGenres(events, metric);

  return {
    total: all.length,
    items: all.slice(offset, offset + limit),
  };
}

export function computeChrono(params: URLSearchParams): ChronoData {
  const events = filterEvents(params);
  const metric = params.get("metric") || "ms";
  const dayMap = new Map<string, { plays: number; total_ms: number; tracks: Set<string> }>();
  const matrixMap = new Map<string, { dow: number; hour: number; plays: number; total_ms: number }>();
  const hourTotals = new Array(24).fill(0);
  const monthMap = new Map<string, { plays: number; total_ms: number; artists: Set<string> }>();
  const artistMonth = new Map<string, Map<string, number>>();
  const artistNames = new Map<string, string>();
  const artistTotal = new Map<string, number>();

  const slots = [
    { label: "Nuit (00h-06h)", value: 0 },
    { label: "Matin (06h-12h)", value: 0 },
    { label: "Après-midi (12h-18h)", value: 0 },
    { label: "Soirée (18h-00h)", value: 0 },
  ];

  for (const e of events) {
    const val = metric === "plays" ? 1 : e.play_duration_ms;
    let d = dayMap.get(e.date);
    if (!d) {
      d = { plays: 0, total_ms: 0, tracks: new Set() };
      dayMap.set(e.date, d);
    }
    d.plays += 1;
    d.total_ms += e.play_duration_ms;
    d.tracks.add(e.track_key);

    const mk = `${e.dow}:${e.hour}`;
    let cell = matrixMap.get(mk);
    if (!cell) {
      cell = { dow: e.dow, hour: e.hour, plays: 0, total_ms: 0 };
      matrixMap.set(mk, cell);
    }
    cell.plays += 1;
    cell.total_ms += e.play_duration_ms;
    hourTotals[e.hour] += val;

    slots[Math.floor(e.hour / 6)].value += val;

    let m = monthMap.get(e.month);
    if (!m) {
      m = { plays: 0, total_ms: 0, artists: new Set() };
      monthMap.set(e.month, m);
    }
    m.plays += 1;
    m.total_ms += e.play_duration_ms;
    m.artists.add(e.artist_group_key);

    artistNames.set(e.artist_group_key, e.artist_name);
    artistTotal.set(e.artist_group_key, (artistTotal.get(e.artist_group_key) || 0) + val);
    let am = artistMonth.get(e.artist_group_key);
    if (!am) {
      am = new Map();
      artistMonth.set(e.artist_group_key, am);
    }
    am.set(e.month, (am.get(e.month) || 0) + val);
  }

  let peakHour = 0;
  for (let h = 1; h < 24; h++) {
    if (hourTotals[h] > hourTotals[peakHour]) peakHour = h;
  }

  const slotSum = slots.reduce((s, x) => s + x.value, 0) || 1;
  const months = Array.from(monthMap.keys()).sort();
  const topArtistKeys = Array.from(artistTotal.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([k]) => k);

  return {
    heatmap: Array.from(dayMap.entries())
      .map(([date, v]) => ({ date, plays: v.plays, total_ms: v.total_ms, unique_tracks: v.tracks.size }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    matrix: Array.from(matrixMap.values()),
    time_slots: slots.map((s) => ({
      label: s.label,
      value: s.value,
      share_pct: Math.round((s.value / slotSum) * 1000) / 10,
    })),
    peak_hour: peakHour,
    monthly_trend: months.map((month) => {
      const v = monthMap.get(month)!;
      return { month, plays: v.plays, total_ms: v.total_ms, unique_artists: v.artists.size };
    }),
    evolution: {
      months,
      artists: topArtistKeys.map((key) => ({
        key,
        name: artistNames.get(key) || key,
        values: months.map((m) => artistMonth.get(key)?.get(m) || 0),
      })),
    },
  };
}

export function computePersona(params: URLSearchParams): PersonaData {
  const events = filterEvents(params);
  const totalMs = events.reduce((s, e) => s + e.play_duration_ms, 0) || 1;
  const uniqueArtists = new Set(events.map((e) => e.artist_group_key)).size;
  const nightMs = events
    .filter((e) => e.hour >= 22 || e.hour < 5)
    .reduce((s, e) => s + e.play_duration_ms, 0);
  const avgComp =
    events.length > 0 ? events.reduce((s, e) => s + e.completion_ratio, 0) / events.length : 0;

  const yearWeights = new Map<number, { plays: number; total_ms: number }>();
  let datedMs = 0;
  let datedPlays = 0;
  for (const e of events) {
    const ry = trackMeta(e.track_key)?.release_year ?? e.release_year;
    if (ry && ry >= 1920 && ry <= 2030) {
      datedMs += e.play_duration_ms;
      datedPlays += 1;
      const cur = yearWeights.get(ry) || { plays: 0, total_ms: 0 };
      cur.plays += 1;
      cur.total_ms += e.play_duration_ms;
      yearWeights.set(ry, cur);
    }
  }

  let meanYear: number | null = null;
  let medianYear: number | null = null;
  if (datedMs > 0) {
    let weightedSum = 0;
    for (const [y, v] of yearWeights) weightedSum += y * v.total_ms;
    meanYear = Math.round(weightedSum / datedMs);
    let acc = 0;
    for (const [y, v] of Array.from(yearWeights.entries()).sort((a, b) => a[0] - b[0])) {
      acc += v.total_ms;
      if (acc >= datedMs / 2) {
        medianYear = y;
        break;
      }
    }
  }

  const decadeMap = new Map<number, { plays: number; total_ms: number }>();
  for (const [y, v] of yearWeights) {
    const dec = Math.floor(y / 10) * 10;
    const cur = decadeMap.get(dec) || { plays: 0, total_ms: 0 };
    cur.plays += v.plays;
    cur.total_ms += v.total_ms;
    decadeMap.set(dec, cur);
  }
  const decades = Array.from(decadeMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([decade, v]) => ({
      decade,
      label: `${decade}s`,
      plays: v.plays,
      total_ms: v.total_ms,
      share_pct: datedMs > 0 ? Math.round((v.total_ms / datedMs) * 1000) / 10 : 0,
    }));

  const heartDecade =
    decades.length > 0 ? [...decades].sort((a, b) => b.total_ms - a.total_ms)[0].label : null;
  const nowYear = new Date().getFullYear();
  const listeningAge = medianYear ? Math.max(15, Math.min(85, nowYear - medianYear + 18)) : null;

  const explorationScore = Math.min(100, Math.round((uniqueArtists / Math.max(1, events.length / 10)) * 60));
  const nightScore = Math.min(100, Math.round((nightMs / totalMs) * 250));
  const loyaltyScore = Math.round(avgComp * 100);

  return {
    persona: {
      title: nightScore > 55 ? "Noctambule Audiophile" : explorationScore > 65 ? "Explorateur Sonore" : "Collectionneur Vinyle",
      tagline: "Votre empreinte musicale calculée 100 % localement.",
      description: `Basé sur ${events.length.toLocaleString("fr-FR")} écoutes et ${uniqueArtists} artistes uniques.`,
      radial_scores: [
        { axis: "Exploration", score: explorationScore, detail: `${uniqueArtists} artistes` },
        { axis: "Fidélité", score: loyaltyScore, detail: `${loyaltyScore}% complétion` },
        { axis: "Nocturne", score: nightScore, detail: `${Math.round((nightMs / totalMs) * 100)}% nuit` },
        { axis: "Albums", score: Math.min(100, Math.round(avgComp * 95)), detail: "Écoute intégrale" },
        { axis: "Éclectisme", score: Math.min(100, 40 + decades.length * 12), detail: `${decades.length} décennies` },
      ],
    },
    listening_age: {
      age: listeningAge,
      weighted_median_year: medianYear,
      weighted_mean_year: meanYear,
      heart_decade: heartDecade,
      dated_coverage_pct: events.length > 0 ? Math.round((datedPlays / events.length) * 1000) / 10 : 0,
      dated_plays: datedPlays,
      eras: decades.map((d) => ({ label: d.label, share_pct: d.share_pct, total_ms: d.total_ms })),
      decades,
      years: Array.from(yearWeights.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([year, v]) => ({ year, ...v })),
    },
  };
}

export function computeBehavior(params: URLSearchParams): BehaviorData {
  const allEvents = filterEvents(params, true);
  const endMap = new Map<string, { count: number; total_ms: number }>();
  const trackStats = new Map<
    string,
    {
      sample: StoredPlayEvent;
      raw_plays: number;
      skips_30s: number;
      total_ms: number;
      compSum: number;
      maxConsec: number;
      loopRepeats: number;
      peakDate: string;
    }
  >();

  let prevKey = "";
  let curRun = 0;
  let totalConsec = 0;

  for (const e of allEvents) {
    const code = e.end_reason_type || "UNKNOWN";
    const er = endMap.get(code) || { count: 0, total_ms: 0 };
    er.count += 1;
    er.total_ms += e.play_duration_ms;
    endMap.set(code, er);

    let st = trackStats.get(e.track_key);
    if (!st) {
      st = {
        sample: e,
        raw_plays: 0,
        skips_30s: 0,
        total_ms: 0,
        compSum: 0,
        maxConsec: 1,
        loopRepeats: 0,
        peakDate: e.date,
      };
      trackStats.set(e.track_key, st);
    }
    st.raw_plays += 1;
    st.total_ms += e.play_duration_ms;
    st.compSum += e.completion_ratio;
    if (e.play_duration_ms < 30_000) st.skips_30s += 1;

    if (e.track_key === prevKey) {
      curRun += 1;
      totalConsec += 1;
      st.loopRepeats += 1;
      if (curRun > st.maxConsec) {
        st.maxConsec = curRun;
        st.peakDate = e.date;
      }
    } else {
      curRun = 1;
      prevKey = e.track_key;
    }
  }

  const totalCount = allEvents.length || 1;
  const end_reasons = Array.from(endMap.entries())
    .map(([code, v]) => ({
      code,
      label: code.replace(/_/g, " ").toLowerCase(),
      count: v.count,
      share_pct: Math.round((v.count / totalCount) * 1000) / 10,
      total_ms: v.total_ms,
    }))
    .sort((a, b) => b.count - a.count);

  const trackEntries = Array.from(trackStats.values()).map((st) => {
    const meta = trackMeta(st.sample.track_key);
    return {
      track_key: st.sample.track_key,
      song_name: st.sample.song_name,
      artist_name: st.sample.artist_name,
      album_name: st.sample.album_name,
      artwork_url: meta?.artwork_url ?? null,
      preview_url: meta?.preview_url ?? null,
      plays: st.raw_plays,
      raw_plays: st.raw_plays,
      total_ms: st.total_ms,
      skips_30s: st.skips_30s,
      avg_completion_pct: Math.round((st.compSum / Math.max(1, st.raw_plays)) * 1000) / 10,
      skip_rate_pct: Math.round((st.skips_30s / Math.max(1, st.raw_plays)) * 1000) / 10,
      max_consecutive: st.maxConsec,
      loop_repeats: st.loopRepeats,
      peak_date: st.peakDate,
    };
  });

  const untouchables = trackEntries
    .filter((t) => t.raw_plays >= 3 && t.skips_30s === 0)
    .sort((a, b) => b.raw_plays - a.raw_plays)
    .slice(0, 10);

  const most_skipped = trackEntries
    .filter((t) => t.skips_30s > 0)
    .sort((a, b) => b.skips_30s - a.skips_30s)
    .slice(0, 10);

  const looped = trackEntries
    .filter((t) => t.max_consecutive >= 2)
    .sort((a, b) => b.max_consecutive - a.max_consecutive || b.loop_repeats - a.loop_repeats);

  // Obsession phases: 14-day sliding windows where an artist spikes vs baseline
  const validEvents = filterEvents(params);
  const totalValidMs = validEvents.reduce((s, e) => s + e.play_duration_ms, 0) || 1;
  const artistBaselineMs = new Map<string, number>();
  const artistNamesMap = new Map<string, string>();
  const artistArtMap = new Map<string, string | null>();
  const byDateArtist = new Map<string, Map<string, { plays: number; total_ms: number }>>();
  const dateTotalMs = new Map<string, number>();

  for (const e of validEvents) {
    artistBaselineMs.set(
      e.artist_group_key,
      (artistBaselineMs.get(e.artist_group_key) || 0) + e.play_duration_ms
    );
    artistNamesMap.set(e.artist_group_key, e.artist_name);
    if (!artistArtMap.get(e.artist_group_key)) {
      artistArtMap.set(e.artist_group_key, trackMeta(e.track_key)?.artwork_url ?? null);
    }
    dateTotalMs.set(e.date, (dateTotalMs.get(e.date) || 0) + e.play_duration_ms);
    let dm = byDateArtist.get(e.date);
    if (!dm) {
      dm = new Map();
      byDateArtist.set(e.date, dm);
    }
    const cur = dm.get(e.artist_group_key) || { plays: 0, total_ms: 0 };
    cur.plays += 1;
    cur.total_ms += e.play_duration_ms;
    dm.set(e.artist_group_key, cur);
  }

  const uniqueDates = Array.from(dateTotalMs.keys()).sort();
  const phaseCandidates: BehaviorData["phases"] = [];
  const stepDays = Math.max(1, Math.floor(uniqueDates.length / 40));
  for (let i = 0; i < uniqueDates.length; i += stepDays) {
    const startDate = uniqueDates[i];
    const startMs = Date.parse(`${startDate}T00:00:00Z`);
    const endLimit = startMs + 14 * 86_400_000;
    let endDate = startDate;
    let winTotalMs = 0;
    const winArtist = new Map<string, { plays: number; total_ms: number }>();

    for (let j = i; j < uniqueDates.length; j++) {
      const d = uniqueDates[j];
      const dMs = Date.parse(`${d}T00:00:00Z`);
      if (dMs > endLimit) break;
      endDate = d;
      winTotalMs += dateTotalMs.get(d) || 0;
      const dm = byDateArtist.get(d);
      if (dm) {
        for (const [ak, v] of dm) {
          const acc = winArtist.get(ak) || { plays: 0, total_ms: 0 };
          acc.plays += v.plays;
          acc.total_ms += v.total_ms;
          winArtist.set(ak, acc);
        }
      }
    }
    if (winTotalMs <= 0) continue;
    for (const [ak, v] of winArtist) {
      if (v.plays < 5) continue;
      const winShare = v.total_ms / winTotalMs;
      const baseShare = (artistBaselineMs.get(ak) || 1) / totalValidMs;
      const lift = winShare / Math.max(0.005, baseShare);
      if (lift >= 1.5 && winShare >= 0.15) {
        phaseCandidates.push({
          artist_group_key: ak,
          artist_name: artistNamesMap.get(ak) || ak,
          artwork_url: artistArtMap.get(ak) ?? null,
          start_date: startDate,
          end_date: endDate,
          plays: v.plays,
          total_ms: v.total_ms,
          lift: Math.round(lift * 100) / 100,
          window_share_pct: Math.round(winShare * 1000) / 10,
          baseline_share_pct: Math.round(baseShare * 1000) / 10,
        });
      }
    }
  }
  const seenPhaseArtist = new Set<string>();
  const phases = phaseCandidates
    .sort((a, b) => b.lift * b.plays - a.lift * a.plays)
    .filter((p) => {
      if (seenPhaseArtist.has(p.artist_group_key)) return false;
      seenPhaseArtist.add(p.artist_group_key);
      return true;
    })
    .slice(0, 10);

  // Lyrics analytics (Apple Music LYRIC_DISPLAY events)
  const pidRaw = params.get("profile_id");
  const pids = new Set(serverlessDb.resolveProfileIds(pidRaw ? Number(pidRaw) : null));
  const yearFilter = params.get("year") ? Number(params.get("year")) : null;
  const lyricEvs = serverlessDb.lyricEvents.filter(
    (le) => pids.has(le.profile_id) && (!yearFilter || le.year === yearFilter)
  );
  const dtMap = new Map<string, number>();
  const langMap = new Map<string, number>();
  const lTrackMap = new Map<
    string,
    { song: string; artist: string; album: string; lang: string; count: number }
  >();
  for (const le of lyricEvs) {
    dtMap.set(le.display_type, (dtMap.get(le.display_type) || 0) + 1);
    langMap.set(le.display_language, (langMap.get(le.display_language) || 0) + 1);
    const cur = lTrackMap.get(le.track_key) || {
      song: le.song_name,
      artist: le.artist_name,
      album: le.album_name,
      lang: le.display_language,
      count: 0,
    };
    cur.count += 1;
    lTrackMap.set(le.track_key, cur);
  }

  return {
    end_reasons,
    untouchables,
    most_skipped,
    loops: {
      total_consecutive_repeats: totalConsec,
      record_loop: looped[0] ?? null,
      top_looped: looped.slice(0, 10),
    },
    phases,
    lyrics: {
      total_views: lyricEvs.length,
      display_types: Array.from(dtMap.entries())
        .map(([type, count]) => ({ type, count }))
        .sort((a, b) => b.count - a.count),
      languages: Array.from(langMap.entries())
        .map(([lang, count]) => ({ lang, count }))
        .sort((a, b) => b.count - a.count),
      top_tracks: Array.from(lTrackMap.entries())
        .map(([tk, v]) => ({
          track_key: tk,
          song_name: v.song,
          artist_name: v.artist,
          album_name: v.album,
          artwork_url: trackMeta(tk)?.artwork_url ?? null,
          plays: v.count,
          total_ms: 0,
          lang: v.lang,
          lyric_views: v.count,
        }))
        .sort((a, b) => b.lyric_views - a.lyric_views)
        .slice(0, 10),
    },
  };
}

function computeGini(values: number[]): { k: number; gini: number; effective_core: number; lorenz: Array<{ p: number; l: number }> } {
  const sorted = values.filter((v) => v > 0).sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) return { k: 0, gini: 0, effective_core: 0, lorenz: [] };
  const total = sorted.reduce((s, v) => s + v, 0) || 1;
  let cum = 0;
  let area = 0;
  const lorenz: Array<{ p: number; l: number }> = [{ p: 0, l: 0 }];
  const step = Math.max(1, Math.floor(n / 20));
  for (let i = 0; i < n; i++) {
    cum += sorted[i];
    const l = cum / total;
    area += l;
    if ((i + 1) % step === 0 || i === n - 1) {
      lorenz.push({ p: Math.round(((i + 1) / n) * 1000) / 1000, l: Math.round(l * 1000) / 1000 });
    }
  }
  const gini = Math.max(0, Math.min(1, 1 - (2 * area - 1) / n));
  let core = 0;
  let coreSum = 0;
  for (let i = n - 1; i >= 0; i--) {
    coreSum += sorted[i];
    core += 1;
    if (coreSum >= total * 0.8) break;
  }
  return { k: n, gini: Math.round(gini * 1000) / 1000, effective_core: core, lorenz };
}

export function computeScience(params: URLSearchParams): ScienceData {
  const events = filterEvents(params);
  const dayPlays = new Map<string, number>();
  const artistMs = new Map<string, number>();
  const trackMs = new Map<string, number>();
  const transMap = new Map<string, { from_key: string; from_name: string; to_key: string; to_name: string; count: number }>();

  const deviceArtists = new Map<string, Map<string, number>>();
  const artistLifecycle = new Map<
    string,
    {
      name: string;
      genre: string;
      artwork: string | null;
      plays: number;
      total_ms: number;
      dates: string[];
      months: Map<string, number>;
    }
  >();
  const bridgeMap = new Map<
    string,
    { name: string; primary_genre: string; cross: number; genres: Set<string> }
  >();

  let prev: StoredPlayEvent | null = null;
  for (const e of events) {
    dayPlays.set(e.date, (dayPlays.get(e.date) || 0) + 1);
    artistMs.set(e.artist_group_key, (artistMs.get(e.artist_group_key) || 0) + e.play_duration_ms);
    trackMs.set(e.track_key, (trackMs.get(e.track_key) || 0) + e.play_duration_ms);

    const g = trackMeta(e.track_key)?.genre || e.genre || "Unknown";
    if (e.device_label) {
      let dm = deviceArtists.get(e.device_label);
      if (!dm) {
        dm = new Map();
        deviceArtists.set(e.device_label, dm);
      }
      dm.set(e.artist_group_key, (dm.get(e.artist_group_key) || 0) + e.play_duration_ms);
    }

    let lc = artistLifecycle.get(e.artist_group_key);
    if (!lc) {
      lc = {
        name: e.artist_name,
        genre: g,
        artwork: trackMeta(e.track_key)?.artwork_url ?? null,
        plays: 0,
        total_ms: 0,
        dates: [],
        months: new Map(),
      };
      artistLifecycle.set(e.artist_group_key, lc);
    }
    lc.plays += 1;
    lc.total_ms += e.play_duration_ms;
    lc.dates.push(e.date);
    lc.months.set(e.month, (lc.months.get(e.month) || 0) + 1);

    if (prev && prev.session_id === e.session_id && prev.artist_group_key !== e.artist_group_key) {
      const k = `${prev.artist_group_key}->${e.artist_group_key}`;
      const cur = transMap.get(k) || {
        from_key: prev.artist_group_key,
        from_name: prev.artist_name,
        to_key: e.artist_group_key,
        to_name: e.artist_name,
        count: 0,
      };
      cur.count += 1;
      transMap.set(k, cur);

      const prevGenre = trackMeta(prev.track_key)?.genre || prev.genre || "Unknown";
      if (prevGenre !== g && prevGenre !== "Unknown" && g !== "Unknown") {
        const b1 = bridgeMap.get(prev.artist_group_key) || {
          name: prev.artist_name,
          primary_genre: prevGenre,
          cross: 0,
          genres: new Set<string>(),
        };
        b1.cross += 1;
        b1.genres.add(g);
        bridgeMap.set(prev.artist_group_key, b1);

        const b2 = bridgeMap.get(e.artist_group_key) || {
          name: e.artist_name,
          primary_genre: g,
          cross: 0,
          genres: new Set<string>(),
        };
        b2.cross += 1;
        b2.genres.add(prevGenre);
        bridgeMap.set(e.artist_group_key, b2);
      }
    }
    prev = e;
  }

  // Eddington number
  const counts = Array.from(dayPlays.values()).sort((a, b) => b - a);
  let E = 0;
  for (let i = 0; i < counts.length; i++) {
    if (counts[i] >= i + 1) E = i + 1;
    else break;
  }
  const nextTarget = E + 1;
  const daysAtNext = counts.filter((c) => c >= nextTarget).length;

  // Shannon entropy over artists
  const totalArtistMs = Array.from(artistMs.values()).reduce((s, v) => s + v, 0) || 1;
  let bits = 0;
  for (const ms of artistMs.values()) {
    const p = ms / totalArtistMs;
    if (p > 0) bits -= p * Math.log2(p);
  }
  const maxBits = artistMs.size > 1 ? Math.log2(artistMs.size) : 1;

  // Entropy by device
  const entropy_by_device: ScienceData["entropy_by_device"] = [];
  for (const [device, aMap] of deviceArtists) {
    const dTotal = Array.from(aMap.values()).reduce((s, v) => s + v, 0) || 1;
    let dBits = 0;
    for (const ms of aMap.values()) {
      const p = ms / dTotal;
      if (p > 0) dBits -= p * Math.log2(p);
    }
    const dNorm = aMap.size > 1 ? dBits / Math.log2(aMap.size) : 0;
    entropy_by_device.push({
      device,
      hours: Math.round((dTotal / 3_600_000) * 10) / 10,
      unique_artists: aMap.size,
      entropy_bits: Math.round(dBits * 100) / 100,
      entropy_norm: Math.round(dNorm * 1000) / 1000,
      style: dNorm >= 0.78 ? "Explorateur" : dNorm >= 0.55 ? "Équilibré" : "Confort",
    });
  }
  entropy_by_device.sort((a, b) => b.hours - a.hours);

  // Survival archetypes & retention curve
  const survivalCounts: Record<string, number> = {
    Pilier: 0,
    "Comète": 0,
    "Résurgent": 0,
    "Découverte": 0,
  };
  const survivalArtists: ScienceData["survival"]["artists"] = [];
  const monthRetention = new Array(13).fill(0);
  let totalSurvivalArtists = 0;

  for (const [ak, lc] of artistLifecycle) {
    if (lc.plays < 3) continue;
    totalSurvivalArtists += 1;
    const sortedDates = lc.dates.sort();
    const firstMs = Date.parse(`${sortedDates[0]}T00:00:00Z`);
    const lastMs = Date.parse(`${sortedDates[sortedDates.length - 1]}T00:00:00Z`);
    const midMs = Date.parse(`${sortedDates[Math.floor(sortedDates.length / 2)]}T00:00:00Z`);
    const spanDays = Math.max(1, Math.round((lastMs - firstMs) / 86_400_000));
    const halfLifeDays = Math.max(1, Math.round((midMs - firstMs) / 86_400_000));
    const activeMonths = lc.months.size;

    let peakMonth = "";
    let peakPlays = 0;
    for (const [m, c] of lc.months) {
      if (c > peakPlays) {
        peakPlays = c;
        peakMonth = m;
      }
    }
    const peakSharePct = Math.round((peakPlays / lc.plays) * 1000) / 10;

    let archetype = "Découverte";
    if (activeMonths >= 6 && peakSharePct < 45) archetype = "Pilier";
    else if (spanDays >= 180 && activeMonths <= 4) archetype = "Résurgent";
    else if (peakSharePct >= 60) archetype = "Comète";
    survivalCounts[archetype] = (survivalCounts[archetype] || 0) + 1;

    const spanMonths = Math.min(12, Math.floor(spanDays / 30));
    for (let m = 0; m <= spanMonths; m++) monthRetention[m] += 1;

    survivalArtists.push({
      artist_key: ak,
      artist_name: lc.name,
      artwork_url: lc.artwork,
      archetype,
      plays: lc.plays,
      hours: Math.round((lc.total_ms / 3_600_000) * 10) / 10,
      span_days: spanDays,
      half_life_days: halfLifeDays,
      active_months: activeMonths,
      peak_month: peakMonth,
      peak_share_pct: peakSharePct,
    });
  }
  survivalArtists.sort((a, b) => b.hours - a.hours);

  const survivalCurve =
    totalSurvivalArtists > 0
      ? monthRetention.map((cnt, idx) => ({
          month_age: idx,
          retention_pct: Math.round((cnt / totalSurvivalArtists) * 1000) / 10,
        }))
      : [];

  // Bridge artists
  const bridge_artists: ScienceData["bridge_artists"] = Array.from(bridgeMap.entries())
    .map(([ak, b]) => ({
      artist_key: ak,
      artist_name: b.name,
      primary_genre: b.primary_genre,
      cross_transitions: b.cross,
      connected_genres: Array.from(b.genres).slice(0, 5),
      bridge_score: Math.round(b.cross * (1 + b.genres.size * 0.35) * 10) / 10,
    }))
    .sort((a, b) => b.bridge_score - a.bridge_score)
    .slice(0, 12);

  return {
    duckdb_parquet_rows: events.length,
    eddington: {
      eddington: E,
      next_target: nextTarget,
      days_at_next: daysAtNext,
      days_needed_for_next: Math.max(0, nextTarget - daysAtNext),
    },
    gini_artists: computeGini(Array.from(artistMs.values())),
    gini_tracks: computeGini(Array.from(trackMs.values())),
    shannon_entropy: {
      bits: Math.round(bits * 100) / 100,
      normalized: Math.round((bits / maxBits) * 1000) / 1000,
      perplexity: Math.round(Math.pow(2, bits) * 10) / 10,
    },
    entropy_by_device,
    survival: {
      counts: survivalCounts,
      curve: survivalCurve,
      artists: survivalArtists.slice(0, 20),
    },
    bridge_artists,
    top_transitions: Array.from(transMap.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 15),
  };
}

export function computeEras(params: URLSearchParams): ErasData {
  const events = filterEvents(params);
  if (events.length === 0) return { algorithm: "browser-quarters", eras: [], change_points: [] };

  const byYear = new Map<number, StoredPlayEvent[]>();
  for (const e of events) {
    const arr = byYear.get(e.year) || [];
    arr.push(e);
    byYear.set(e.year, arr);
  }

  const years = Array.from(byYear.keys()).sort((a, b) => a - b);
  const eras = years.map((yr, index) => {
    const evs = byYear.get(yr)!;
    const topArtists = aggregateArtists(evs, "ms").slice(0, 3);
    const topGenre = aggregateGenres(evs, "ms")[0]?.genre || "Eclectic";
    const totalMs = evs.reduce((s, e) => s + e.play_duration_ms, 0);
    return {
      index,
      title: `Ère ${yr} · ${topGenre}`,
      dominant_genre: topGenre,
      start_week: `${yr}-W01`,
      end_week: `${yr}-W52`,
      start_date: evs[0].date,
      end_date: evs[evs.length - 1].date,
      start_month: `${yr}-01`,
      end_month: `${yr}-12`,
      plays: evs.length,
      hours: Math.round((totalMs / 3_600_000) * 10) / 10,
      top_artists: topArtists.map((a) => ({
        artist_key: a.artist_group_key,
        artist_name: a.artist_name,
        artwork_url: a.artwork_url,
      })),
    };
  });

  return {
    algorithm: "browser-temporal-segmentation",
    eras,
    change_points: eras.slice(1).map((e) => e.start_date),
  };
}

const GENRE_KEY_PRIOR: Record<string, string> = {
  electronic: "F# minor",
  dance: "A minor",
  rock: "E minor",
  "hip-hop/rap": "C minor",
  rap: "D minor",
  pop: "A minor",
  jazz: "D minor",
  alternative: "G major",
  classical: "C major",
  metal: "E minor",
};

export function computeCamelot(params: URLSearchParams): CamelotData {
  const events = filterEvents(params);
  const map = new Map<string, { code: string; number: number; ring: string; musical_key: string; plays: number; total_ms: number; tracks: Set<string> }>();

  for (const e of events) {
    const meta = trackMeta(e.track_key);
    const mk =
      meta?.musical_key ||
      GENRE_KEY_PRIOR[(meta?.genre || e.genre || "").toLowerCase()] ||
      "A minor";
    const c = CAMELOT_MAP[mk] || CAMELOT_MAP["A minor"];
    let rec = map.get(c.code);
    if (!rec) {
      rec = { ...c, musical_key: mk, plays: 0, total_ms: 0, tracks: new Set() };
      map.set(c.code, rec);
    }
    rec.plays += 1;
    rec.total_ms += e.play_duration_ms;
    rec.tracks.add(e.track_key);
  }

  const cells = Array.from(map.values())
    .map((r) => ({
      code: r.code,
      number: r.number,
      ring: r.ring,
      musical_key: r.musical_key,
      plays: r.plays,
      total_ms: r.total_ms,
      tracks_count: r.tracks.size,
      hours: Math.round((r.total_ms / 3_600_000) * 10) / 10,
    }))
    .sort((a, b) => b.total_ms - a.total_ms);

  const wheel = cells.map((c) => ({
    code: c.code,
    camelot_code: c.code,
    count: c.plays,
    tracks_count: c.tracks_count,
  }));

  return { cells, wheel, dominant: cells[0] ? { code: cells[0].code } : null };
}

const ICEBERG_TIERS: Array<[number, string, string, number, number]> = [
  [1, "Surface · Mainstream", "Artistes mondiaux incontournables", 0, 14],
  [2, "Soleil · Grand Public", "Stars internationales & classiques", 14, 26],
  [3, "Lagon · Reconnu", "Scène majeure & têtes d'affiche", 26, 38],
  [4, "Crépuscule · Culte", "Références de niche & esthètes", 38, 52],
  [5, "Fosse · Alternatif", "Curations pointues & indépendants", 52, 65],
  [6, "Minuit · Underground", "Trésors peu connus du grand public", 65, 78],
  [7, "Hadale · Confidentiel", "Micro-scènes & découvertes rares", 78, 90],
  [8, "Abysse · Ultra-Rare", "Pépites secrètes & obscurité pure", 90, 101],
];

function deterministicHashByte(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 256;
}

export function computeIceberg(params: URLSearchParams): {
  obscurity_index: number;
  verdict: string;
  tiers: Array<{ level: number; name: string; subtitle: string; artists: any[] }>;
} {
  const events = filterEvents(params);
  const artists = aggregateArtists(events, params.get("metric") || "ms").slice(0, 120);
  const tiers = ICEBERG_TIERS.map(([level, name, subtitle]) => ({
    level,
    name,
    subtitle,
    artists: [] as any[],
  }));

  const obscurities: number[] = [];
  for (const a of artists) {
    const obs = Math.round((20 + (deterministicHashByte(a.artist_group_key) / 255) * 76) * 10) / 10;
    obscurities.push(obs);
    const item = {
      artist_key: a.artist_group_key,
      artist_name: a.artist_name,
      genre: a.primary_genre || "Autre",
      artwork_url: a.artwork_url,
      plays: a.plays,
      hours: Math.round((a.total_ms / 3_600_000) * 100) / 100,
      obscurity_score: obs,
      source: "local_rarity",
    };
    let placed = false;
    for (let i = 0; i < ICEBERG_TIERS.length; i++) {
      const [, , , lo, hi] = ICEBERG_TIERS[i];
      if (obs >= lo && obs < hi) {
        tiers[i].artists.push(item);
        placed = true;
        break;
      }
    }
    if (!placed) tiers[tiers.length - 1].artists.push(item);
  }

  const avgObs =
    obscurities.length > 0
      ? Math.round((obscurities.reduce((s, v) => s + v, 0) / obscurities.length) * 10) / 10
      : 0;
  return {
    obscurity_index: avgObs,
    verdict:
      avgObs >= 65
        ? "Explorateur des Abysses"
        : avgObs >= 45
        ? "Diggeur Éclectique"
        : "Mélomane Pop & Culte",
    tiers,
  };
}

export function computeCompass(params: URLSearchParams): {
  quadrants: Array<{ id: string; label: string; count: number; share_pct: number }>;
  points: Array<{ track_key: string; song_name: string; artist_name: string; valence: number; energy: number; plays: number }>;
} {
  const events = filterEvents(params);
  const tracks = aggregateTracks(events, "ms").slice(0, 60);
  const quadCounts: Record<string, number> = {
    euphoric: 0,
    intense: 0,
    chill: 0,
    melancholic: 0,
  };
  const points = tracks.map((t) => {
    const meta = trackMeta(t.track_key);
    const bpm = meta?.bpm || 115;
    const energy = Math.min(1, Math.max(0.1, (bpm - 60) / 100));
    const isMajor = (meta?.musical_key || "").toLowerCase().includes("major");
    const valence = Math.min(1, Math.max(0.1, (isMajor ? 0.65 : 0.35) + ((t.avg_completion_pct || 80) - 70) / 150));
    if (energy >= 0.5 && valence >= 0.5) quadCounts.euphoric += t.plays;
    else if (energy >= 0.5 && valence < 0.5) quadCounts.intense += t.plays;
    else if (energy < 0.5 && valence >= 0.5) quadCounts.chill += t.plays;
    else quadCounts.melancholic += t.plays;

    return {
      track_key: t.track_key,
      song_name: t.song_name,
      artist_name: t.artist_name,
      valence: Math.round(valence * 100) / 100,
      energy: Math.round(energy * 100) / 100,
      plays: t.plays,
    };
  });

  const total = Object.values(quadCounts).reduce((s, v) => s + v, 0) || 1;
  return {
    quadrants: [
      { id: "euphoric", label: "Euphorique & Solaire", count: quadCounts.euphoric, share_pct: Math.round((quadCounts.euphoric / total) * 1000) / 10 },
      { id: "intense", label: "Intense & Électrique", count: quadCounts.intense, share_pct: Math.round((quadCounts.intense / total) * 1000) / 10 },
      { id: "chill", label: "Doux & Contemplatif", count: quadCounts.chill, share_pct: Math.round((quadCounts.chill / total) * 1000) / 10 },
      { id: "melancholic", label: "Mélancolique & Nocturne", count: quadCounts.melancholic, share_pct: Math.round((quadCounts.melancholic / total) * 1000) / 10 },
    ],
    points,
  };
}

export function computeAtlas(params: URLSearchParams): AtlasData {
  const events = filterEvents(params);
  const artistAgg = aggregateArtists(events, "ms");
  const nodes: AtlasData["nodes"] = [];
  const countriesMap = new Map<string, { country_iso: string; country_name: string; artists: number; plays: number; total_ms: number }>();

  for (const a of artistAgg) {
    const sampleTrack = Object.values(serverlessDb.tracks).find(
      (t) => t.artist_group_key === a.artist_group_key && t.lat != null && t.lng != null
    );
    if (!sampleTrack || sampleTrack.lat == null || sampleTrack.lng == null) continue;
    const iso = sampleTrack.country_iso || "XX";
    const cname = sampleTrack.country_name || iso;
    nodes.push({
      artist_key: a.artist_group_key,
      artist_name: a.artist_name,
      genre: a.primary_genre || "Unknown",
      artwork_url: a.artwork_url,
      country_iso: iso,
      country_name: cname,
      city: sampleTrack.city || "",
      lat: sampleTrack.lat,
      lng: sampleTrack.lng,
      plays: a.plays,
      hours: Math.round((a.total_ms / 3_600_000) * 10) / 10,
      total_ms: a.total_ms,
    });
    const c = countriesMap.get(iso) || { country_iso: iso, country_name: cname, artists: 0, plays: 0, total_ms: 0 };
    c.artists += 1;
    c.plays += a.plays;
    c.total_ms += a.total_ms;
    countriesMap.set(iso, c);
  }

  return {
    home: { label: "Paris", lat: 48.8566, lng: 2.3522 },
    nodes,
    countries: Array.from(countriesMap.values())
      .map((c) => ({ ...c, hours: Math.round((c.total_ms / 3_600_000) * 10) / 10 }))
      .sort((a, b) => b.hours - a.hours),
    mapped_count: nodes.length,
    total_considered: artistAgg.length,
  };
}

export function computeGalaxy(params: URLSearchParams): GalaxyData {
  const events = filterEvents(params);
  const top = aggregateArtists(events, "ms").slice(0, 40);
  const topSet = new Set(top.map((a) => a.artist_group_key));
  const edgeMap = new Map<string, { source: string; target: string; weight: number }>();

  let prev: StoredPlayEvent | null = null;
  for (const e of events) {
    if (
      prev &&
      prev.session_id === e.session_id &&
      prev.artist_group_key !== e.artist_group_key &&
      topSet.has(prev.artist_group_key) &&
      topSet.has(e.artist_group_key)
    ) {
      const [s, t] = [prev.artist_group_key, e.artist_group_key].sort();
      const k = `${s}|${t}`;
      const cur = edgeMap.get(k) || { source: s, target: t, weight: 0 };
      cur.weight += 1;
      edgeMap.set(k, cur);
    }
    prev = e;
  }

  return {
    nodes: top.map((a) => ({
      artist_group_key: a.artist_group_key,
      artist_name: a.artist_name,
      genre: a.primary_genre || "Unknown",
      plays: a.plays,
      total_ms: a.total_ms,
      artwork_url: a.artwork_url,
    })),
    edges: Array.from(edgeMap.values()).sort((a, b) => b.weight - a.weight).slice(0, 80),
  };
}

export function computeWrapped(params: URLSearchParams): WrappedData {
  const ov = computeOverview(params);
  const beh = computeBehavior(params);
  const chrono = computeChrono(params);
  const totalHours = ov.kpis.total_hours;
  const topA = ov.top_artists[0];
  const topT = ov.top_tracks[0];
  const topAl = ov.top_albums[0];

  let signatureSong: string | undefined;
  let gloryMonth: { month: string; plays: number; total_ms: number } | null = null;
  if (topA) {
    const aDetail = computeDetailArtist(topA.artist_group_key, params);
    signatureSong = aDetail.top_tracks[0]?.song_name;
    if (aDetail.monthly.length > 0) {
      gloryMonth = [...aDetail.monthly].sort((a, b) => b.total_ms - a.total_ms)[0];
    }
  }

  return {
    period_label: params.get("year") || "Toute la période",
    kpis: {
      plays: ov.kpis.plays,
      total_ms: ov.kpis.total_ms,
      active_days: ov.kpis.active_days,
      total_sessions: ov.kpis.total_sessions,
    },
    equivalents: [
      { label: "Vols Paris–Tokyo", value: (totalHours / 12.5).toFixed(1), detail: "à 12h30 le vol" },
      { label: "Albums vinyle 33T", value: String(Math.round(totalHours / 0.75)), detail: "de 45 minutes" },
      { label: "Jours non-stop", value: (totalHours / 24).toFixed(1), detail: "24h/24 sans pause" },
    ],
    top_artist: topA
      ? {
          artist_group_key: topA.artist_group_key,
          artist_name: topA.artist_name,
          artwork_url: topA.artwork_url,
          first_discovered: topA.first_discovered || undefined,
          plays: topA.plays,
          total_ms: topA.total_ms,
          unique_tracks: topA.unique_tracks,
          unique_albums: topA.unique_albums,
          signature_song: signatureSong,
          glory_month: gloryMonth,
        }
      : null,
    top_track: topT ?? null,
    top_album: topAl ?? null,
    top_loop: beh.loops.record_loop,
    top_phase: beh.phases[0] ?? null,
    rhythm: { peak_hour: chrono.peak_hour },
  };
}

export function computeSearch(params: URLSearchParams): SearchData {
  const q = (params.get("q") || "").trim().toLowerCase();
  const events = filterEvents(params);
  const allTracks = aggregateTracks(events, "ms");
  const filtered = q
    ? allTracks.filter(
        (t) =>
          t.song_name.toLowerCase().includes(q) ||
          t.artist_name.toLowerCase().includes(q) ||
          t.album_name.toLowerCase().includes(q)
      )
    : allTracks;

  return {
    query: q,
    total: filtered.length,
    tracks: filtered.slice(0, 60),
    results: filtered.slice(0, 60),
    lyrics_matches: [],
  };
}

export function computeSessions(params: URLSearchParams): { total: number; items: any[] } {
  const events = filterEvents(params);
  const map = new Map<number, StoredPlayEvent[]>();
  for (const e of events) {
    const arr = map.get(e.session_id) || [];
    arr.push(e);
    map.set(e.session_id, arr);
  }
  const items = Array.from(map.entries())
    .map(([session_id, evs]) => ({
      session_id,
      start_local: evs[0].started_at_local,
      end_local: evs[evs.length - 1].started_at_local,
      plays: evs.length,
      total_ms: evs.reduce((s, e) => s + e.play_duration_ms, 0),
      unique_artists: new Set(evs.map((e) => e.artist_group_key)).size,
      top_artist: evs[0].artist_name,
    }))
    .sort((a, b) => b.start_local.localeCompare(a.start_local));

  return { total: items.length, items: items.slice(0, 100) };
}

export function computeHistory(params: URLSearchParams): { total: number; items: any[] } {
  const events = filterEvents(params).sort((a, b) =>
    b.started_at_local.localeCompare(a.started_at_local)
  );
  const limit = Math.min(200, Math.max(1, Number(params.get("limit") || 50)));
  const offset = Math.max(0, Number(params.get("offset") || 0));
  return {
    total: events.length,
    items: events.slice(offset, offset + limit).map((e) => ({
      ...e,
      artwork_url: trackMeta(e.track_key)?.artwork_url ?? null,
    })),
  };
}

export function exportHistoryCsv(params: URLSearchParams): string {
  const events = filterEvents(params).sort((a, b) =>
    b.started_at_local.localeCompare(a.started_at_local)
  );
  const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = ["started_at_local,song_name,artist_name,album_name,play_duration_ms,genre,device_label"];
  for (const e of events) {
    lines.push(
      [e.started_at_local, e.song_name, e.artist_name, e.album_name, e.play_duration_ms, e.genre, e.device_label]
        .map(esc)
        .join(",")
    );
  }
  return lines.join("\n");
}

export function computeDetailArtist(artistKey: string, params: URLSearchParams): ArtistDetailData {
  const events = filterEvents(params).filter((e) => e.artist_group_key === artistKey);
  const topTracks = aggregateTracks(events, "ms");
  const topAlbums = aggregateAlbums(events, "ms");
  const totalMs = events.reduce((s, e) => s + e.play_duration_ms, 0);
  const monthMap = new Map<string, { plays: number; total_ms: number }>();
  const dayMap = new Map<string, { plays: number; total_ms: number }>();

  for (const e of events) {
    const m = monthMap.get(e.month) || { plays: 0, total_ms: 0 };
    m.plays += 1;
    m.total_ms += e.play_duration_ms;
    monthMap.set(e.month, m);
    const d = dayMap.get(e.date) || { plays: 0, total_ms: 0 };
    d.plays += 1;
    d.total_ms += e.play_duration_ms;
    dayMap.set(e.date, d);
  }

  let bestDay: { date: string; plays: number; total_ms: number } | null = null;
  for (const [date, v] of dayMap) {
    if (!bestDay || v.total_ms > bestDay.total_ms) bestDay = { date, ...v };
  }

  return {
    artist_group_key: artistKey,
    summary: {
      artist_name: events[0]?.artist_name ?? artistKey,
      genre: events[0]?.genre ?? null,
      artwork_url: topTracks[0]?.artwork_url ?? null,
      plays: events.length,
      total_ms: totalMs,
      unique_tracks: topTracks.length,
      unique_albums: topAlbums.length,
      active_days: dayMap.size,
      avg_completion_pct:
        events.length > 0
          ? Math.round((events.reduce((s, e) => s + e.completion_ratio, 0) / events.length) * 1000) / 10
          : 0,
      skip_rate_pct:
        events.length > 0
          ? Math.round((events.filter((e) => e.play_duration_ms < 30_000).length / events.length) * 1000) / 10
          : 0,
      first_discovered: events.length > 0 ? events.map((e) => e.date).sort()[0] : null,
      last_played: events.length > 0 ? events.map((e) => e.date).sort().reverse()[0] : null,
    },
    best_day: bestDay,
    monthly: Array.from(monthMap.entries())
      .map(([month, v]) => ({ month, ...v }))
      .sort((a, b) => a.month.localeCompare(b.month)),
    top_tracks: topTracks.slice(0, 20),
    top_albums: topAlbums.slice(0, 20),
  };
}

export function computeDetailAlbum(albumKey: string, params: URLSearchParams): AlbumDetailData {
  const events = filterEvents(params).filter((e) => e.album_group_key === albumKey);
  const tracks = aggregateTracks(events, "ms");
  const totalMs = events.reduce((s, e) => s + e.play_duration_ms, 0);
  const monthMap = new Map<string, { plays: number; total_ms: number }>();
  for (const e of events) {
    const m = monthMap.get(e.month) || { plays: 0, total_ms: 0 };
    m.plays += 1;
    m.total_ms += e.play_duration_ms;
    monthMap.set(e.month, m);
  }
  return {
    album_group_key: albumKey,
    summary: {
      album_name: events[0]?.album_name ?? albumKey,
      artist_name: events[0]?.artist_name ?? null,
      artist_group_key: events[0]?.artist_group_key ?? null,
      genre: events[0]?.genre ?? null,
      release_year: tracks[0]?.release_year ?? events[0]?.release_year ?? null,
      artwork_url: tracks[0]?.artwork_url ?? null,
      plays: events.length,
      total_ms: totalMs,
      unique_tracks: tracks.length,
      avg_completion_pct:
        events.length > 0
          ? Math.round((events.reduce((s, e) => s + e.completion_ratio, 0) / events.length) * 1000) / 10
          : 0,
      skip_rate_pct:
        events.length > 0
          ? Math.round((events.filter((e) => e.play_duration_ms < 30_000).length / events.length) * 1000) / 10
          : 0,
      first_discovered: events.length > 0 ? events.map((e) => e.date).sort()[0] : null,
      last_played: events.length > 0 ? events.map((e) => e.date).sort().reverse()[0] : null,
    },
    tracks,
    monthly: Array.from(monthMap.entries())
      .map(([month, v]) => ({ month, ...v }))
      .sort((a, b) => a.month.localeCompare(b.month)),
  };
}

export function computeDetailDay(date: string, params: URLSearchParams): DayDetailData {
  const events = filterEvents(params)
    .filter((e) => e.date === date)
    .sort((a, b) => a.started_at_local.localeCompare(b.started_at_local));
  return {
    date,
    plays: events.length,
    total_ms: events.reduce((s, e) => s + e.play_duration_ms, 0),
    events: events.map((e) => ({
      id: e.id,
      started_at_local: e.started_at_local,
      play_duration_ms: e.play_duration_ms,
      media_duration_ms: e.media_duration_ms,
      completion_ratio: e.completion_ratio,
      end_reason_type: e.end_reason_type,
      device_label: e.device_label,
      container_type: e.container_type,
      playlist_name: e.playlist_name,
      session_id: e.session_id,
      track_key: e.track_key,
      song_name: e.song_name,
      album_name: e.album_name,
      artist_name: e.artist_name,
      artist_group_key: e.artist_group_key,
      artwork_url: trackMeta(e.track_key)?.artwork_url ?? null,
      preview_url: trackMeta(e.track_key)?.preview_url ?? null,
    })),
  };
}

export function computeVinylCrate(params: URLSearchParams): {
  total: number;
  albums: VinylCrateAlbum[];
  items: VinylCrateAlbum[];
} {
  const events = filterEvents(params);
  const albums = aggregateAlbums(events, params.get("metric") || "ms");
  const limit = Math.min(120, Math.max(1, Number(params.get("limit") || 48)));

  const items: VinylCrateAlbum[] = albums.slice(0, limit).map((a, idx) => {
    const pressing = serverlessDb.pressings[a.album_group_key];
    return {
      album_key: a.album_group_key,
      album_name: a.album_name,
      artist_name: a.artist_name,
      genre: "Vinyl",
      release_year: a.release_year ?? null,
      artwork_url: a.artwork_url ?? null,
      back_cover_url: pressing?.back_cover_url ?? null,
      medium_label_url: pressing?.medium_label_url ?? null,
      plays: a.plays,
      total_ms: a.total_ms,
      track_count: a.unique_tracks,
      last_played: a.first_discovered ?? null,
      label_name: pressing?.label_name ?? "AMDataWrap Pressing",
      catalog_number: pressing?.catalog_number ?? `AMDW-${String(idx + 1).padStart(3, "0")}`,
      country: pressing?.country ?? "FR",
      disc_count: pressing?.disc_count ?? 1,
      vinyl_color_hex: pressing?.vinyl_color_hex ?? VINYL_COLORS[idx % VINYL_COLORS.length],
      has_real_pressing: Boolean(pressing?.has_real_pressing),
    };
  });

  return { total: albums.length, albums: items, items };
}

export function computeVinylDetail(albumKey: string, params: URLSearchParams): VinylDetail {
  const detail = computeDetailAlbum(albumKey, params);
  const pressing = serverlessDb.pressings[albumKey];
  const tracks = detail.tracks;

  // Split tracks into Side A / Side B
  const mid = Math.ceil(tracks.length / 2);
  const sideATracks = tracks.slice(0, mid).map((t, i) => ({
    number: `A${i + 1}`,
    title: t.song_name,
    artist_name: t.artist_name,
    track_key: t.track_key,
    duration_ms: t.duration_ms || 210_000,
    plays: t.plays,
    preview_url: t.preview_url,
  }));
  const sideBTracks = tracks.slice(mid).map((t, i) => ({
    number: `B${i + 1}`,
    title: t.song_name,
    artist_name: t.artist_name,
    track_key: t.track_key,
    duration_ms: t.duration_ms || 210_000,
    plays: t.plays,
    preview_url: t.preview_url,
  }));

  const sides: VinylSide[] = pressing?.sides ?? [
    {
      side: "A",
      total_duration_ms: sideATracks.reduce((s, t) => s + t.duration_ms, 0),
      tracks: sideATracks,
    },
    ...(sideBTracks.length > 0
      ? [
          {
            side: "B",
            total_duration_ms: sideBTracks.reduce((s, t) => s + t.duration_ms, 0),
            tracks: sideBTracks,
          },
        ]
      : []),
  ];

  return {
    album_key: albumKey,
    album_name: detail.summary.album_name || albumKey,
    artist_name: detail.summary.artist_name || "Artiste",
    genre: detail.summary.genre || "Unknown",
    release_year: detail.summary.release_year,
    artwork_url: detail.summary.artwork_url,
    back_cover_url: pressing?.back_cover_url ?? null,
    medium_label_url: pressing?.medium_label_url ?? null,
    label_name: pressing?.label_name ?? "AMDataWrap Pressing",
    catalog_number: pressing?.catalog_number ?? "AMDW-001",
    country: pressing?.country ?? "FR",
    disc_count: pressing?.disc_count ?? 1,
    vinyl_color_hex: pressing?.vinyl_color_hex ?? "#141414",
    has_real_pressing: Boolean(pressing?.has_real_pressing),
    total_plays: detail.summary.plays,
    total_ms: detail.summary.total_ms,
    sides,
    tracks,
  };
}
