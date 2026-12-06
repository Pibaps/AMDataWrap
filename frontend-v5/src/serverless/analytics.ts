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
      const isValidLastfm =
        e.play_duration_ms >= 30_000 &&
        (e.completion_ratio >= 0.5 || e.play_duration_ms >= 240_000);
      if (!isValidLastfm) return false;
    } else if (skipMode === "custom") {
      if (e.play_duration_ms < minSeconds * 1000) return false;
      if (minComp > 0 && e.completion_ratio < minComp && e.play_duration_ms < 240_000) return false;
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

function aggregateArtists(
  events: StoredPlayEvent[],
  metric: string,
  allEvents?: StoredPlayEvent[]
): OverviewArtistItem[] {
  const skipStats = new Map<string, { raw: number; skips: number }>();
  if (allEvents) {
    for (const e of allEvents) {
      const cur = skipStats.get(e.artist_group_key) || { raw: 0, skips: 0 };
      cur.raw += 1;
      if (e.play_duration_ms < 30_000) cur.skips += 1;
      skipStats.set(e.artist_group_key, cur);
    }
  }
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
    if (e.album_group_key) rec.albums.add(e.album_group_key);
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
      const ss = skipStats.get(key);
      const skipRatePct = ss && ss.raw > 0
        ? Math.round((ss.skips / ss.raw) * 1000) / 10
        : Math.round((r.skips / Math.max(1, r.plays)) * 1000) / 10;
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
        skip_rate_pct: skipRatePct,
      };
    })
    .sort((a, b) => metricValue(metric, b.plays, b.total_ms) - metricValue(metric, a.plays, a.total_ms))
    .map((item, idx) => ({ ...item, rank: idx + 1 }));
}

function aggregateAlbums(
  events: StoredPlayEvent[],
  metric: string,
  allEvents?: StoredPlayEvent[]
): OverviewAlbumItem[] {
  const skipStats = new Map<string, { raw: number; skips: number }>();
  if (allEvents) {
    for (const e of allEvents) {
      if (!e.album_group_key) continue;
      const cur = skipStats.get(e.album_group_key) || { raw: 0, skips: 0 };
      cur.raw += 1;
      if (e.play_duration_ms < 30_000) cur.skips += 1;
      skipStats.set(e.album_group_key, cur);
    }
  }
  const map = new Map<
    string,
    {
      name: string;
      artist: string;
      artistKey: string;
      year: number | null;
      artworkVotes: Map<string, { tracks: Set<string>; plays: number }>;
      plays: number;
      total_ms: number;
      tracks: Set<string>;
      first: string;
      compSum: number;
    }
  >();

  for (const e of events) {
    const meta = trackMeta(e.track_key);
    const albumKey = meta?.album_group_key || e.album_group_key;
    const albumName = meta?.album_name || e.album_name;
    if (!albumKey) continue;
    let rec = map.get(albumKey);
    if (!rec) {
      rec = {
        name: albumName,
        artist: e.artist_name,
        artistKey: e.artist_group_key,
        year: meta?.release_year ?? e.release_year,
        artworkVotes: new Map(),
        plays: 0,
        total_ms: 0,
        tracks: new Set(),
        first: e.date,
        compSum: 0,
      };
      map.set(albumKey, rec);
    }
    rec.plays += 1;
    rec.total_ms += e.play_duration_ms;
    rec.tracks.add(e.track_key);
    if (e.date < rec.first) rec.first = e.date;
    rec.compSum += e.completion_ratio;
    if (meta?.artwork_url) {
      let vote = rec.artworkVotes.get(meta.artwork_url);
      if (!vote) {
        vote = { tracks: new Set(), plays: 0 };
        rec.artworkVotes.set(meta.artwork_url, vote);
      }
      vote.tracks.add(e.track_key);
      vote.plays += 1;
    }
    if (!rec.year && (meta?.release_year ?? e.release_year)) {
      rec.year = meta?.release_year ?? e.release_year;
    }
  }

  return Array.from(map.entries())
    .map(([key, r]) => {
      const ss = skipStats.get(key);
      // Majority consensus cover (exact port of backend/app/analytics/overview.py:486-492)
      let bestArt: string | null = null;
      let bestTwoPlus = -1;
      let bestPlays = -1;
      let bestCount = -1;
      for (const [url, v] of r.artworkVotes) {
        const tc = v.tracks.size;
        const twoPlus = tc >= 2 ? 1 : 0;
        if (
          twoPlus > bestTwoPlus ||
          (twoPlus === bestTwoPlus && v.plays > bestPlays) ||
          (twoPlus === bestTwoPlus && v.plays === bestPlays && tc > bestCount)
        ) {
          bestTwoPlus = twoPlus;
          bestPlays = v.plays;
          bestCount = tc;
          bestArt = url;
        }
      }
      return {
        album_group_key: key,
        album_name: r.name,
        artist_name: r.artist,
        artist_group_key: r.artistKey,
        release_year: r.year,
        artwork_url: bestArt,
        plays: r.plays,
        total_ms: r.total_ms,
        unique_tracks: r.tracks.size,
        first_discovered: r.first,
        avg_completion_pct: Math.round((r.compSum / Math.max(1, r.plays)) * 1000) / 10,
        skip_rate_pct: ss && ss.raw > 0 ? Math.round((ss.skips / ss.raw) * 1000) / 10 : 0,
      };
    })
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
        album: meta?.album_name || e.album_name,
        albumKey: meta?.album_group_key || e.album_group_key,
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
  const allEvents = filterEvents(params, true);
  const metric = params.get("metric") || "ms";
  const totalMs = events.reduce((s, e) => s + e.play_duration_ms, 0);
  const artists = aggregateArtists(events, metric, allEvents);
  const albums = aggregateAlbums(events, metric, allEvents);
  const tracks = aggregateTracks(events, metric);
  const genres = aggregateGenres(events, metric);

  const rawSkips30s = allEvents.reduce((s, e) => s + (e.play_duration_ms < 30_000 ? 1 : 0), 0);
  const skipRate30sPct =
    allEvents.length > 0 ? Math.round((rawSkips30s / allEvents.length) * 1000) / 10 : 0;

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
      skip_rate_30s_pct: skipRate30sPct,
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
  const allEvents = filterEvents(params, true);
  const metric = params.get("metric") || "ms";
  const limit = Math.min(200, Math.max(1, Number(params.get("limit") || 50)));
  const offset = Math.max(0, Number(params.get("offset") || 0));

  const all =
    kind === "artists"
      ? aggregateArtists(events, metric, allEvents)
      : kind === "albums"
      ? aggregateAlbums(events, metric, allEvents)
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
    { label: "Matin (6h–12h)", value: 0 },
    { label: "Journée (12h–18h)", value: 0 },
    { label: "Soirée (18h–23h)", value: 0 },
    { label: "Nuit (23h–6h)", value: 0 },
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

    if (e.hour >= 6 && e.hour < 12) slots[0].value += val;
    else if (e.hour >= 12 && e.hour < 18) slots[1].value += val;
    else if (e.hour >= 18 && e.hour < 23) slots[2].value += val;
    else slots[3].value += val;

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
    matrix: Array.from(matrixMap.values()).map((c) => ({
      ...c,
      dow_label: ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"][c.dow] ?? "",
      value: metric === "plays" ? c.plays : c.total_ms,
    })),
    time_slots: slots.map((s) => ({
      label: s.label,
      value: metric === "plays" ? s.value : Math.round((s.value / 3_600_000) * 10) / 10,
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
  const listeningAge = medianYear ? Math.max(15, Math.min(85, 19 + (nowYear - medianYear))) : null;

  // Exact 6-axis Persona parity with backend/app/analytics/persona.py
  const allEvents = filterEvents(params, true);
  const rawSkips30s = allEvents.reduce((s, e) => s + (e.play_duration_ms < 30_000 ? 1 : 0), 0);
  const skipRate = allEvents.length > 0 ? rawSkips30s / allEvents.length : 0;

  const artistMsMap = new Map<string, number>();
  let albumMs = 0;
  const uniqueTracksSet = new Set<string>();
  for (const e of events) {
    artistMsMap.set(e.artist_group_key, (artistMsMap.get(e.artist_group_key) || 0) + e.play_duration_ms);
    if (e.container_type === "ALBUM") albumMs += e.play_duration_ms;
    uniqueTracksSet.add(e.track_key);
  }
  const artistDist = Array.from(artistMsMap.values()).sort((a, b) => b - a);
  const totalArtMs = artistDist.reduce((s, v) => s + v, 0) || 1;
  const top10Share = artistDist.slice(0, 10).reduce((s, v) => s + v, 0) / totalArtMs;
  const scoreFidelite = Math.min(100, Math.round(top10Share * 145));

  const nArtists = artistDist.length;
  let normEntropy = 0;
  if (nArtists > 1) {
    let ent = 0;
    for (const ms of artistDist) {
      if (ms > 0) {
        const p = ms / totalArtMs;
        ent -= p * Math.log(p);
      }
    }
    const maxEnt = Math.log(nArtists);
    normEntropy = maxEnt > 0 ? ent / maxEnt : 0;
  }
  const scoreDiversite = Math.min(100, Math.round(normEntropy * 115));
  const scoreEndurance = Math.min(100, Math.max(0, Math.round((avgComp * 0.7 + (1 - skipRate) * 0.3) * 100)));
  const nightShare = nightMs / totalMs;
  const scoreNoctambulisme = Math.min(100, Math.round(nightShare * 260));

  let oldMs = 0;
  for (const [y, v] of yearWeights) {
    if (y <= nowYear - 10) oldMs += v.total_ms;
  }
  const oldShare = datedMs > 0 ? oldMs / datedMs : 0;
  const scoreNostalgie = Math.min(100, Math.round(oldShare * 125));

  // Consecutive repeats in same session (valid events chronologically sorted)
  const seqSorted = [...events].sort((a, b) => a.started_at_local.localeCompare(b.started_at_local));
  let consecutiveRepeats = 0;
  for (let i = 1; i < seqSorted.length; i++) {
    if (
      seqSorted[i].track_key === seqSorted[i - 1].track_key &&
      seqSorted[i].session_id === seqSorted[i - 1].session_id
    ) {
      consecutiveRepeats += 1;
    }
  }
  const loopRate = consecutiveRepeats / Math.max(events.length, 1);
  const playsPerTrack = events.length / Math.max(uniqueTracksSet.size, 1);
  const scoreBoucles = Math.min(100, Math.round(loopRate * 450 + Math.min(40, playsPerTrack * 6)));
  const albumShare = albumMs / totalMs;

  const candidates = [
    {
      w: scoreNoctambulisme * 1.05,
      title: "Le Noctambule",
      tagline: "Quand la ville s'endort, tes écouteurs s'allument.",
      description: `${(nightShare * 100).toFixed(1)}% de ton temps d'écoute se déroule entre 22h et 5h du matin. Tu transformes la nuit en salle de concert privée, privilégiant l'immersion tardive.`,
    },
    {
      w: scoreBoucles * 1.02 + (consecutiveRepeats >= 150 ? 15 : 0),
      title: "Le Monomaniaque Passionné",
      tagline: "Quand un titre te touche, tu l'uses jusqu'à la corde.",
      description: `Avec ${consecutiveRepeats} écoutes en boucle consécutives et ${(top10Share * 100).toFixed(1)}% de ton temps concentré sur ton Top 10, tu vis tes coups de cœur par phases intenses.`,
    },
    {
      w: scoreDiversite * 1.0 + (nArtists >= 400 ? 10 : 0),
      title: "L'Explorateur Sonore",
      tagline: "Toujours un nouvel horizon dans la file d'attente.",
      description: `${nArtists} artistes uniques parcourus avec une forte entropie musicale. Tu navigues librement d'un univers à l'autre sans jamais t'enfermer.`,
    },
    {
      w: scoreNostalgie * 1.02,
      title: "Le Voyageur Temporel",
      tagline: "Les meilleurs disques traversent les décennies.",
      description: `${(oldShare * 100).toFixed(1)}% de ton écoute est dédiée à des morceaux sortis il y a plus de 10 ans. Tu cultives un catalogue intemporel où les classiques règnent.`,
    },
    {
      w: scoreEndurance * 0.95 + albumShare * 60,
      title: "L'Archiviste d'Albums",
      tagline: "Chaque piste mérite d'aller jusqu'à la dernière note.",
      description: `Un taux d'endurance de ${scoreEndurance}/100 et une écoute attentive qui respecte le rythme des œuvres.`,
    },
    {
      w: skipRate > 0.35 ? skipRate * 180 : 0,
      title: "Le Zappeur Exigeant",
      tagline: "Tu sais en 15 secondes si un morceau mérite ton moment.",
      description: `Avec ${(skipRate * 100).toFixed(1)}% de skips rapides, tu sculptes ta file d'attente au millimètre jusqu'à trouver exactement la bonne vibe.`,
    },
  ];
  candidates.sort((a, b) => b.w - a.w);
  const picked = candidates[0];

  return {
    persona: {
      title: picked.title,
      tagline: picked.tagline,
      description: picked.description,
      radial_scores: [
        { axis: "Fidélité", score: scoreFidelite, detail: `${(top10Share * 100).toFixed(1)}% sur le Top 10 artistes` },
        { axis: "Diversité", score: scoreDiversite, detail: `${nArtists} artistes uniques` },
        { axis: "Endurance", score: scoreEndurance, detail: `${(avgComp * 100).toFixed(1)}% de complétion moyenne` },
        { axis: "Noctambulisme", score: scoreNoctambulisme, detail: `${(nightShare * 100).toFixed(1)}% écouté entre 22h et 5h` },
        { axis: "Nostalgie", score: scoreNostalgie, detail: `${(oldShare * 100).toFixed(1)}% de titres de plus de 10 ans` },
        { axis: "Boucles", score: scoreBoucles, detail: `${consecutiveRepeats} écoutes consécutives en boucle` },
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

  // Loops strictly on VALID events chronologically sorted & within the SAME session (matching backend/app/analytics/behavior.py)
  const validEventsSorted = [...filterEvents(params)].sort((a, b) =>
    a.started_at_local.localeCompare(b.started_at_local)
  );
  const loopCounts = new Map<string, number>();
  const maxStreakByTrack = new Map<string, { maxConsec: number; peakDate: string; sample: StoredPlayEvent }>();
  let totalConsec = 0;

  if (validEventsSorted.length > 0) {
    let curKey = validEventsSorted[0].track_key;
    let curSess = validEventsSorted[0].session_id;
    let curLen = 1;
    let curDate = validEventsSorted[0].date;
    let curSample = validEventsSorted[0];

    for (let i = 1; i < validEventsSorted.length; i++) {
      const e = validEventsSorted[i];
      if (e.track_key === curKey && e.session_id === curSess) {
        curLen += 1;
        totalConsec += 1;
        loopCounts.set(curKey, (loopCounts.get(curKey) || 0) + 1);
      } else {
        if (curLen >= 2) {
          const prev = maxStreakByTrack.get(curKey);
          if (!prev || curLen > prev.maxConsec) {
            maxStreakByTrack.set(curKey, { maxConsec: curLen, peakDate: curDate, sample: curSample });
          }
        }
        curKey = e.track_key;
        curSess = e.session_id;
        curLen = 1;
        curDate = e.date;
        curSample = e;
      }
    }
    if (curLen >= 2) {
      const prev = maxStreakByTrack.get(curKey);
      if (!prev || curLen > prev.maxConsec) {
        maxStreakByTrack.set(curKey, { maxConsec: curLen, peakDate: curDate, sample: curSample });
      }
    }
  }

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
  }

  for (const [tk, info] of maxStreakByTrack) {
    const st = trackStats.get(tk);
    if (st) {
      st.maxConsec = info.maxConsec;
      st.loopRepeats = loopCounts.get(tk) || info.maxConsec - 1;
      st.peakDate = info.peakDate;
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
  // Scan every active day (no 40-day jumps that skip 14-day obsession peaks!)
  const minWindowPlays = validEvents.length > 1000 ? 25 : 5;
  for (let i = 0; i < uniqueDates.length; i++) {
    const startDate = uniqueDates[i];
    const startMs = Date.parse(`${startDate}T00:00:00Z`);
    const endLimit = startMs + 13 * 86_400_000;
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
      if (v.plays < minWindowPlays) continue;
      const winShare = v.total_ms / winTotalMs;
      const baseShare = (artistBaselineMs.get(ak) || 1) / totalValidMs;
      const lift = winShare / Math.max(0.005, baseShare);
      if (lift >= 2.0 && winShare >= 0.25) {
        phaseCandidates.push({
          artist_group_key: ak,
          artist_name: artistNamesMap.get(ak) || ak,
          artwork_url: artistArtMap.get(ak) ?? null,
          start_date: startDate,
          end_date: endDate,
          plays: v.plays,
          total_ms: v.total_ms,
          lift: Math.round(lift * 10) / 10,
          window_share_pct: Math.round(winShare * 1000) / 10,
          baseline_share_pct: Math.round(baseShare * 1000) / 10,
        });
      }
    }
  }
  const seenPhaseArtist = new Set<string>();
  const phases = phaseCandidates
    .sort((a, b) => b.total_ms * b.window_share_pct - a.total_ms * a.window_share_pct)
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
    const knownGenre = aggregateGenres(evs, "ms").find(
      (g) => g.genre && g.genre.toLowerCase() !== "unknown"
    )?.genre;
    const topGenre = knownGenre || topArtists[0]?.artist_name || "Éclectique";
    const totalMs = evs.reduce((s, e) => s + e.play_duration_ms, 0);
    return {
      index,
      title: `Ère ${yr} · ${topGenre}`,
      dominant_genre: knownGenre || "Éclectique",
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
  const personaData = computePersona(params);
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

  const periodLabel = params.get("year")
    ? `Année ${params.get("year")}`
    : ov.kpis.min_date && ov.kpis.max_date
    ? `${ov.kpis.min_date.slice(0, 7)} → ${ov.kpis.max_date.slice(0, 7)}`
    : "Toute la période";

  return {
    period_label: periodLabel,
    kpis: {
      plays: ov.kpis.plays,
      total_ms: ov.kpis.total_ms,
      active_days: ov.kpis.active_days,
      total_sessions: ov.kpis.total_sessions,
    },
    equivalents: [
      { label: "Vols Paris → Tokyo", value: `${(totalHours / 12.5).toFixed(1)}×`, detail: "12h30 par vol" },
      { label: "Trilogies Seigneur des Anneaux", value: `${(totalHours / 11.4).toFixed(1)}×`, detail: "version longue (11h24)" },
      { label: "Marathons courus", value: `${(totalHours / 4.2).toFixed(1)}×`, detail: "rythme moyen 4h12" },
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
    total_loops: beh.loops.total_consecutive_repeats,
    top_phase: beh.phases[0] ?? null,
    rhythm: { peak_hour: chrono.peak_hour, time_slots: chrono.time_slots },
    persona: personaData.persona,
    listening_age: personaData.listening_age,
    records: ov.records,
    summary_card: {
      top_artists: ov.top_artists.slice(0, 5),
      top_tracks: ov.top_tracks.slice(0, 5),
      top_albums: ov.top_albums.slice(0, 3),
      top_genres: ov.top_genres.slice(0, 5),
    },
  } as WrappedData;
}

function foldSearchText(s: string | null | undefined): string {
  return (s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Fast bounded Damerau-Levenshtein distance for typo-tolerant smart search. */
function damerauDist(a: string, b: string, maxDist = 2): number {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (a === b) return 0;
  const prev2 = new Array<number>(lb + 1);
  const prev1 = new Array<number>(lb + 1);
  const cur = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j++) prev1[j] = j;
  for (let i = 1; i <= la; i++) {
    cur[0] = i;
    let rowMin = i;
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(prev1[j] + 1, cur[j - 1] + 1, prev1[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, prev2[j - 2] + 1);
      }
      cur[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    for (let j = 0; j <= lb; j++) {
      prev2[j] = prev1[j];
      prev1[j] = cur[j];
    }
  }
  return prev1[lb];
}

function smartMatchScore(queryFold: string, queryTokens: string[], targetRaw: string): number {
  const target = foldSearchText(targetRaw);
  if (!target || !queryFold) return 0;
  if (target === queryFold) return 100;
  if (target.startsWith(queryFold)) return 88;
  if (target.includes(queryFold)) return 74;

  // Token-level prefix & typo-tolerant matching
  const targetTokens = target.split(" ");
  let matched = 0;
  let scoreSum = 0;
  for (const qt of queryTokens) {
    if (!qt) continue;
    let bestTok = 0;
    const maxEdits = qt.length >= 6 ? 2 : qt.length >= 4 ? 1 : 0;
    for (const tt of targetTokens) {
      if (tt === qt) {
        bestTok = 1.0;
        break;
      }
      if (tt.startsWith(qt)) {
        bestTok = Math.max(bestTok, 0.85);
      } else if (qt.length >= 3 && tt.includes(qt)) {
        bestTok = Math.max(bestTok, 0.72);
      } else if (maxEdits > 0) {
        const d = damerauDist(qt, tt, maxEdits);
        if (d <= maxEdits) {
          bestTok = Math.max(bestTok, d === 1 ? 0.68 : 0.55);
        }
      }
    }
    if (bestTok > 0) {
      matched += 1;
      scoreSum += bestTok;
    }
  }
  if (queryTokens.length > 0 && matched === queryTokens.length) {
    return Math.round((scoreSum / queryTokens.length) * 70);
  }
  // Full-string typo match for single/two-word queries like "josmna", "mac miler"
  if (queryFold.length >= 4 && Math.abs(target.length - queryFold.length) <= 2) {
    const d = damerauDist(queryFold, target, 2);
    if (d <= 2) return d === 1 ? 64 : 52;
  }
  return 0;
}

export function computeSearch(params: URLSearchParams): SearchData & {
  artists: any[];
  albums: any[];
  did_you_mean: string | null;
  facets: { genres: string[] };
} {
  const rawQ = (params.get("q") || "").trim();
  const qFold = foldSearchText(rawQ);
  const qTokens = qFold ? qFold.split(" ").filter(Boolean) : [];
  const scope = (params.get("scope") || "all").toLowerCase();
  const genreFilter = (params.get("genre") || "").trim().toLowerCase();
  const yearFrom = params.get("year_from") ? Number(params.get("year_from")) : null;
  const yearTo = params.get("year_to") ? Number(params.get("year_to")) : null;
  const minPlays = Number(params.get("min_plays") || 0);
  const sortMode = (params.get("sort") || "relevance").toLowerCase();
  const limit = Math.min(80, Math.max(1, Number(params.get("limit") || 40)));

  const events = filterEvents(params);
  const allEvents = filterEvents(params, true);
  const allArtists = aggregateArtists(events, "ms", allEvents);
  const allAlbums = aggregateAlbums(events, "ms", allEvents);
  const allTracks = aggregateTracks(events, "ms");

  // Facets: available genres sorted by frequency
  const genreCounts = new Map<string, number>();
  for (const a of allArtists) {
    if (a.primary_genre && a.primary_genre !== "Unknown") {
      genreCounts.set(a.primary_genre, (genreCounts.get(a.primary_genre) || 0) + a.plays);
    }
  }
  const facetGenres = Array.from(genreCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([g]) => g)
    .slice(0, 25);

  const sortScored = <T extends { plays: number; total_ms: number }>(
    arr: Array<{ item: T; score: number }>
  ): T[] => {
    arr.sort((a, b) => {
      if (sortMode === "plays") return b.item.plays - a.item.plays || b.score - a.score;
      if (sortMode === "duration") return b.item.total_ms - a.item.total_ms || b.score - a.score;
      return b.score - a.score || b.item.plays - a.item.plays;
    });
    return arr.map((x) => x.item);
  };

  // 1. Artists
  let matchedArtists: any[] = [];
  if (scope === "all" || scope === "artists") {
    const scored: Array<{ item: any; score: number }> = [];
    for (const a of allArtists) {
      if (minPlays > 0 && a.plays < minPlays) continue;
      if (genreFilter && genreFilter !== "all" && (a.primary_genre || "").toLowerCase() !== genreFilter) continue;
      const sc = qFold
        ? Math.max(
            smartMatchScore(qFold, qTokens, a.artist_name),
            smartMatchScore(qFold, qTokens, a.primary_genre || "") * 0.6
          )
        : 50;
      if (sc > 0) {
        scored.push({
          item: {
            ...a,
            track_count: a.unique_tracks,
          },
          score: sc,
        });
      }
    }
    matchedArtists = sortScored(scored).slice(0, 12);
  }

  // 2. Albums
  let matchedAlbums: any[] = [];
  if (scope === "all" || scope === "albums") {
    const scored: Array<{ item: any; score: number }> = [];
    for (const alb of allAlbums) {
      if (minPlays > 0 && alb.plays < minPlays) continue;
      if (yearFrom && (!alb.release_year || alb.release_year < yearFrom)) continue;
      if (yearTo && (!alb.release_year || alb.release_year > yearTo)) continue;
      const sc = qFold
        ? Math.max(
            smartMatchScore(qFold, qTokens, alb.album_name),
            smartMatchScore(qFold, qTokens, alb.artist_name) * 0.85,
            smartMatchScore(qFold, qTokens, `${alb.artist_name} ${alb.album_name}`) * 0.9
          )
        : 50;
      if (sc > 0) scored.push({ item: alb, score: sc });
    }
    matchedAlbums = sortScored(scored).slice(0, 12);
  }

  // 3. Tracks
  let matchedTracks: any[] = [];
  if (scope === "all" || scope === "tracks") {
    const scored: Array<{ item: any; score: number }> = [];
    for (const t of allTracks) {
      if (minPlays > 0 && t.plays < minPlays) continue;
      const meta = trackMeta(t.track_key);
      const tGenre = (meta?.genre || "").toLowerCase();
      if (genreFilter && genreFilter !== "all" && tGenre !== genreFilter) continue;
      const ry = t.release_year ?? meta?.release_year ?? null;
      if (yearFrom && (!ry || ry < yearFrom)) continue;
      if (yearTo && (!ry || ry > yearTo)) continue;
      const sc = qFold
        ? Math.max(
            smartMatchScore(qFold, qTokens, t.song_name),
            smartMatchScore(qFold, qTokens, t.artist_name) * 0.85,
            smartMatchScore(qFold, qTokens, t.album_name) * 0.78,
            smartMatchScore(qFold, qTokens, `${t.artist_name} ${t.song_name}`) * 0.92
          )
        : 50;
      if (sc > 0) scored.push({ item: t, score: sc });
    }
    matchedTracks = sortScored(scored).slice(0, limit);
  }

  // 4. Lyrics matches (from Apple Music LYRIC_DISPLAY events)
  let lyricsMatches: any[] = [];
  if ((scope === "all" || scope === "lyrics") && qFold) {
    const seen = new Set<string>();
    for (const le of serverlessDb.lyricEvents) {
      const sc = Math.max(
        smartMatchScore(qFold, qTokens, le.song_name),
        smartMatchScore(qFold, qTokens, le.artist_name)
      );
      if (sc > 0 && !seen.has(le.track_key)) {
        seen.add(le.track_key);
        lyricsMatches.push({
          track_key: le.track_key,
          song_name: le.song_name,
          artist_name: le.artist_name,
          album_name: le.album_name,
          snippet: `Paroles affichées (${le.display_language || "fr"})`,
        });
      }
      if (lyricsMatches.length >= 15) break;
    }
  }

  // 5. "Did you mean" suggestion when top fuzzy match differs from query
  let didYouMean: string | null = null;
  if (qFold.length >= 4) {
    const topCandidate = matchedArtists[0]?.artist_name || matchedTracks[0]?.song_name || matchedAlbums[0]?.album_name;
    if (topCandidate) {
      const candFold = foldSearchText(topCandidate);
      if (candFold !== qFold && !candFold.includes(qFold) && !qFold.includes(candFold)) {
        didYouMean = topCandidate;
      }
    }
  }

  return {
    query: rawQ,
    total: matchedTracks.length + matchedArtists.length + matchedAlbums.length,
    artists: matchedArtists,
    albums: matchedAlbums,
    tracks: matchedTracks,
    results: matchedTracks,
    lyrics_matches: lyricsMatches,
    did_you_mean: didYouMean,
    facets: { genres: facetGenres },
  };
}

export function computeSessions(params: URLSearchParams): { total: number; items: any[] } {
  const events = filterEvents(params).sort((a, b) =>
    a.started_at_local.localeCompare(b.started_at_local)
  );
  const sortMode = (params.get("sort") || "recent").toLowerCase();
  const map = new Map<number, StoredPlayEvent[]>();
  for (const e of events) {
    const arr = map.get(e.session_id) || [];
    arr.push(e);
    map.set(e.session_id, arr);
  }
  const items = Array.from(map.entries()).map(([session_id, evs]) => {
    const first = evs[0];
    const last = evs[evs.length - 1];
    return {
      session_id,
      local_date: first.date,
      start_local: first.started_at_local,
      end_local: last.started_at_local,
      device_label: first.device_label || null,
      playlist_name: evs.find((x) => x.playlist_name)?.playlist_name || null,
      plays: evs.length,
      total_ms: evs.reduce((s, e) => s + e.play_duration_ms, 0),
      unique_artists: new Set(evs.map((e) => e.artist_group_key)).size,
      top_artist: first.artist_name,
      tracks: evs.map((e) => {
        const meta = trackMeta(e.track_key);
        return {
          track_key: e.track_key,
          song_name: e.song_name,
          artist_name: e.artist_name,
          album_name: e.album_name,
          artwork_url: meta?.artwork_url ?? null,
          preview_url: meta?.preview_url ?? null,
          started_at_local: e.started_at_local,
          completion_ratio: e.completion_ratio,
          play_duration_ms: e.play_duration_ms,
        };
      }),
    };
  });

  if (sortMode === "longest") {
    items.sort((a, b) => b.total_ms - a.total_ms);
  } else if (sortMode === "plays") {
    items.sort((a, b) => b.plays - a.plays);
  } else {
    items.sort((a, b) => b.start_local.localeCompare(a.start_local));
  }

  return { total: items.length, items: items.slice(0, 100) };
}

export function computeHistory(params: URLSearchParams): { total: number; items: any[] } {
  const q = foldSearchText(params.get("q") || "");
  const sortMode = (params.get("sort") || "recent").toLowerCase();
  let events = filterEvents(params);
  if (q) {
    events = events.filter(
      (e) =>
        foldSearchText(e.song_name).includes(q) ||
        foldSearchText(e.artist_name).includes(q) ||
        foldSearchText(e.album_name).includes(q)
    );
  }
  events = [...events];
  if (sortMode === "oldest") {
    events.sort((a, b) => a.started_at_local.localeCompare(b.started_at_local));
  } else if (sortMode === "longest") {
    events.sort((a, b) => b.play_duration_ms - a.play_duration_ms);
  } else {
    events.sort((a, b) => b.started_at_local.localeCompare(a.started_at_local));
  }
  const limit = Math.min(50_000, Math.max(1, Number(params.get("limit") || 5000)));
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
      disc_count: pressing?.disc_count ?? (a.unique_tracks > 12 ? 2 : 1),
      vinyl_color_hex: pressing?.vinyl_color_hex ?? VINYL_COLORS[idx % VINYL_COLORS.length],
      has_real_pressing: Boolean(pressing?.has_real_pressing),
    };
  });

  return { total: albums.length, albums: items, items };
}

function synthesizeVinylSides(
  tracks: AlbumDetailData["tracks"]
): VinylSide[] {
  if (!tracks || tracks.length === 0) return [];
  const totalDurMs = tracks.reduce((s, t) => s + (t.duration_ms || 200_000), 0);
  const isDoubleLp = tracks.length > 12 || (tracks.length >= 8 && totalDurMs > 44 * 60_000);
  const sideLabels = isDoubleLp ? ["A", "B", "C", "D"] : ["A", "B"];
  const numSides = Math.min(sideLabels.length, tracks.length);
  const targetPerSide = Math.max(1, totalDurMs / numSides);

  const buckets: Array<AlbumDetailData["tracks"]> = Array.from({ length: numSides }, () => []);
  let curSide = 0;
  let curDur = 0;

  for (let idx = 0; idx < tracks.length; idx++) {
    const t = tracks[idx];
    const remainingTracks = tracks.length - idx;
    const remainingSides = numSides - curSide - 1;
    const dur = t.duration_ms || 200_000;
    if (
      curSide < numSides - 1 &&
      buckets[curSide].length > 0 &&
      (remainingTracks <= remainingSides ||
        (curDur + dur * 0.5 > targetPerSide && remainingTracks > remainingSides))
    ) {
      curSide += 1;
      curDur = 0;
    }
    buckets[curSide].push(t);
    curDur += dur;
  }

  const sides: VinylSide[] = [];
  for (let sIdx = 0; sIdx < buckets.length; sIdx++) {
    const bucket = buckets[sIdx];
    if (bucket.length === 0) continue;
    const label = sideLabels[sIdx];
    const formatted = bucket.map((t, i) => ({
      number: `${label}${i + 1}`,
      title: t.song_name,
      artist_name: t.artist_name,
      track_key: t.track_key,
      duration_ms: t.duration_ms || 200_000,
      plays: t.plays,
      preview_url: t.preview_url,
    }));
    sides.push({
      side: label,
      total_duration_ms: formatted.reduce((s, x) => s + x.duration_ms, 0),
      tracks: formatted,
    });
  }
  return sides;
}

export function computeVinylDetail(albumKey: string, params: URLSearchParams): VinylDetail {
  const detail = computeDetailAlbum(albumKey, params);
  const pressing = serverlessDb.pressings[albumKey];
  const tracks = detail.tracks;

  const sides: VinylSide[] = pressing?.sides ?? synthesizeVinylSides(tracks);
  const computedDiscCount =
    pressing?.disc_count ?? (sides.length > 2 ? Math.ceil(sides.length / 2) : tracks.length > 12 ? 2 : 1);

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
    disc_count: computedDiscCount,
    vinyl_color_hex: pressing?.vinyl_color_hex ?? "#141414",
    has_real_pressing: Boolean(pressing?.has_real_pressing),
    total_plays: detail.summary.plays,
    total_ms: detail.summary.total_ms,
    sides,
    tracks,
  };
}
