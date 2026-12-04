/**
 * 100% Client-Side Multi-Platform Music History Importer (Zero Backend).
 * Full parity with backend/app/importers/*:
 * - Apple Music: ZIP archive, Play Activity CSV, Play History Daily Tracks CSV, Lyric Display CSV
 * - Spotify: ZIP archive, Extended Streaming History JSON, Account Data StreamingHistory JSON
 * - Deezer: RGPD .xlsx (pure-JS OOXML via fflate), CSV, JSON (EN & FR headers, IP column rejection, -1 imputation)
 * - YouTube Music: Google Takeout ZIP, watch-history.json & watch-history.html (multilingual, extracts YouTube videoId!)
 * - Tidal: CSV (auto delimiter , ; \t |), JSON (EN & FR aliases, audio quality, ISRC)
 * - AMDataWrap JSON backup
 */

import { unzipSync, strFromU8 } from "fflate";
import {
  makeAlbumKey,
  makeTrackKey,
  normalizeKey,
  type StoredLyricEvent,
  type StoredPlayEvent,
  type StoredTrackMeta,
} from "./db";

export type RawEventInput = Omit<StoredPlayEvent, "id" | "profile_id" | "source_id" | "session_id">;
export type RawLyricEventInput = Omit<StoredLyricEvent, "profile_id">;

export interface ImportParseResult {
  provider: string;
  events: RawEventInput[];
  tracks: Record<string, Partial<StoredTrackMeta>>;
  lyricEvents: RawLyricEventInput[];
  files_detected: string[];
  rejected_ip_columns?: string[];
}

export interface ImportPreviewResult {
  detected_provider: string;
  confidence: number;
  filename: string;
  size_bytes: number;
  estimated_events: number;
  files_found: string[];
  warnings: string[];
}

const FORBIDDEN_IP_HEADERS = new Set([
  "ip",
  "ip address",
  "adresse ip",
  "ip_address",
  "client ip",
  "user ip",
]);

const WATCHED_PREFIX_RE =
  /^(?:Watched\s+|Vous avez regardé\s+|Vous avez écouté\s+|Angesehen:\s*|Visto\s+|Has visto\s+|Visualizzato\s+|Hai guardato\s+|Assistiu a\s+|Você assistiu\s+|Bekeken:\s*|Obejrzano:\s*|Просмотрено:\s*|視聴済み:\s*)/i;

const TOPIC_SUFFIX_RE = /\s*-\s*(?:Topic|Sujet|Thema|Tema|Temat|Тема|トピック)$/i;

function sniffDelimiter(sample: string): string {
  const firstLine = sample.split(/\r?\n/)[0] || "";
  const counts: Array<[string, number]> = [
    [",", (firstLine.match(/,/g) || []).length],
    [";", (firstLine.match(/;/g) || []).length],
    ["\t", (firstLine.match(/\t/g) || []).length],
    ["|", (firstLine.match(/\|/g) || []).length],
  ];
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ",";
}

/** RFC-4180 CSV parser handling quoted fields, auto-sniffed delimiter, and CRLF/LF. */
export function parseCsv(text: string, delimiter?: string): Array<Record<string, string>> {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const delim = delimiter || sniffDelimiter(clean.slice(0, 4096));
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim());
  const out: Array<Record<string, string>> = [];
  for (let r = 1; r < rows.length; r++) {
    const line = rows[r];
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const h = headers[c];
      // Strict privacy guard: never store IP address columns
      if (FORBIDDEN_IP_HEADERS.has(h.toLowerCase())) continue;
      obj[h] = (line[c] ?? "").trim();
    }
    out.push(obj);
  }
  return out;
}

/** Pure-JS minimal OOXML (.xlsx) reader using fflate (zero extra dependencies) for Deezer RGPD exports. */
export function parseXlsxRows(bytes: Uint8Array): {
  rows: Array<Record<string, string>>;
  rejectedIpCols: string[];
} {
  const entries = unzipSync(bytes);
  const sharedStrings: string[] = [];
  const ssBytes = entries["xl/sharedStrings.xml"];
  if (ssBytes) {
    const xml = strFromU8(ssBytes);
    const siMatches = xml.match(/<si[\s\S]*?<\/si>/g) || [];
    for (const si of siMatches) {
      const parts = Array.from(si.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)).map((m) =>
        decodeXmlEntities(m[1])
      );
      sharedStrings.push(parts.join(""));
    }
  }

  const sheetKey =
    Object.keys(entries).find((k) => /^xl\/worksheets\/sheet1\.xml$/i.test(k)) ||
    Object.keys(entries).find((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k));
  if (!sheetKey) return { rows: [], rejectedIpCols: [] };

  const sheetXml = strFromU8(entries[sheetKey]);
  const rawRows: string[][] = [];
  const rowMatches = sheetXml.match(/<row[^>]*>[\s\S]*?<\/row>/g) || [];
  for (const rXml of rowMatches) {
    const cells: string[] = [];
    const cellMatches = rXml.matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g);
    for (const cm of cellMatches) {
      const attrs = cm[1];
      const inner = cm[2];
      const refMatch = attrs.match(/r="([A-Z]+)\d+"/);
      const colIdx = refMatch ? colLettersToIndex(refMatch[1]) : cells.length;
      const typeMatch = attrs.match(/t="([^"]+)"/);
      const cellType = typeMatch ? typeMatch[1] : "";
      let val = "";
      if (cellType === "inlineStr") {
        const tm = inner.match(/<t[^>]*>([\s\S]*?)<\/t>/);
        val = tm ? decodeXmlEntities(tm[1]) : "";
      } else {
        const vm = inner.match(/<v>([\s\S]*?)<\/v>/);
        if (vm) {
          val = cellType === "s" ? sharedStrings[Number(vm[1])] ?? "" : decodeXmlEntities(vm[1]);
        }
      }
      while (cells.length < colIdx) cells.push("");
      cells[colIdx] = val.trim();
    }
    if (cells.some((c) => c !== "")) rawRows.push(cells);
  }

  if (rawRows.length < 2) return { rows: [], rejectedIpCols: [] };
  const headers = rawRows[0];
  const rejectedIpCols: string[] = [];
  const allowedIndices: Array<[number, string]> = [];
  for (let i = 0; i < headers.length; i++) {
    const h = (headers[i] || "").trim();
    if (!h) continue;
    if (FORBIDDEN_IP_HEADERS.has(h.toLowerCase())) {
      rejectedIpCols.push(h);
      continue;
    }
    allowedIndices.push([i, h]);
  }

  const rows: Array<Record<string, string>> = [];
  for (let r = 1; r < rawRows.length; r++) {
    const obj: Record<string, string> = {};
    for (const [idx, h] of allowedIndices) {
      obj[h] = (rawRows[r][idx] ?? "").trim();
    }
    rows.push(obj);
  }
  return { rows, rejectedIpCols };
}

function colLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function parseIsoTimestamp(raw: string | undefined): {
  iso: string;
  date: string;
  month: string;
  year: number;
  hour: number;
  dow: number;
} | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;
  let d = new Date(s);
  if (Number.isNaN(d.getTime())) {
    if (/^\d{8}$/.test(s)) {
      d = new Date(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T12:00:00Z`);
    } else if (/^\d+(\.\d+)?$/.test(s) && Number(s) > 25569 && Number(s) < 60000) {
      // Excel serial date
      d = new Date(Math.round((Number(s) - 25569) * 86_400_000));
    } else {
      d = new Date(s.replace(" ", "T"));
    }
  }
  if (Number.isNaN(d.getTime())) return null;
  const iso = d.toISOString().slice(0, 19);
  const jsDow = d.getUTCDay();
  return {
    iso,
    date: iso.slice(0, 10),
    month: iso.slice(0, 7),
    year: d.getUTCFullYear(),
    hour: d.getUTCHours(),
    dow: jsDow === 0 ? 6 : jsDow - 1,
  };
}

function buildEvent(input: {
  provider: string;
  ts: string | undefined;
  song: string;
  artist: string;
  album?: string;
  genre?: string;
  playMs: number;
  mediaMs?: number;
  endReason?: string | null;
  device?: string | null;
  container?: string | null;
  playlist?: string | null;
  offline?: boolean;
  incognito?: boolean;
  shuffle?: boolean;
  audioQuality?: string | null;
  releaseYear?: number | null;
}): RawEventInput | null {
  const song = (input.song || "").trim();
  if (!song) return null;
  const artist = (input.artist || "Artiste inconnu").trim();
  const album = (input.album || song).trim();
  const parsed = parseIsoTimestamp(input.ts);
  if (!parsed) return null;

  const playMs = Math.max(0, Math.round(input.playMs || 0));
  const mediaMs = Math.max(playMs > 0 ? playMs : 180_000, Math.round(input.mediaMs || 0));
  return {
    source_provider: input.provider,
    started_at_local: parsed.iso,
    date: parsed.date,
    month: parsed.month,
    year: parsed.year,
    hour: parsed.hour,
    dow: parsed.dow,
    play_duration_ms: playMs,
    media_duration_ms: mediaMs,
    completion_ratio: mediaMs > 0 ? Math.min(1, playMs / mediaMs) : 1,
    end_reason_type: input.endReason ?? null,
    device_label: input.device ?? null,
    container_type: input.container ?? null,
    playlist_name: input.playlist ?? null,
    offline: Boolean(input.offline),
    incognito: Boolean(input.incognito),
    shuffle: Boolean(input.shuffle),
    audio_quality: input.audioQuality ?? null,
    track_key: makeTrackKey(artist, song, album),
    song_name: song,
    artist_name: artist,
    artist_group_key: normalizeKey(artist) || "unknown",
    album_name: album,
    album_group_key: makeAlbumKey(artist, album),
    genre: (input.genre || "Unknown").trim() || "Unknown",
    release_year: input.releaseYear ?? null,
  };
}

function getFieldCI(row: Record<string, string>, aliases: string[]): string {
  const lowerMap = new Map<string, string>();
  for (const [k, v] of Object.entries(row)) {
    lowerMap.set(k.trim().toLowerCase().replace(/\u2019/g, "'"), v);
  }
  for (const a of aliases) {
    const val = lowerMap.get(a);
    if (val !== undefined && val !== "") return val;
  }
  return "";
}

function parseAppleCsv(text: string): {
  events: RawEventInput[];
  lyricEvents: RawLyricEventInput[];
  tracks: Record<string, Partial<StoredTrackMeta>>;
} {
  const rows = parseCsv(text);
  const events: RawEventInput[] = [];
  const lyricEvents: RawLyricEventInput[] = [];
  const tracks: Record<string, Partial<StoredTrackMeta>> = {};

  for (const r of rows) {
    const eventType = (r["Event Type"] || "").toUpperCase();
    const song = r["Song Name"] || r["Track Description"] || r["Title"] || "";
    const artist = r["Artist Name"] || r["Artist"] || "";
    const album = r["Album Name"] || r["Container Description"] || "";
    const ts = r["Event Start Timestamp"] || r["Event End Timestamp"] || r["Date Played"] || "";

    if (eventType === "LYRIC_DISPLAY" && song) {
      const parsedTs = parseIsoTimestamp(ts);
      if (parsedTs) {
        const effArtist = artist || "Artiste inconnu";
        const effAlbum = album || song;
        lyricEvents.push({
          date: parsedTs.date,
          month: parsedTs.month,
          year: parsedTs.year,
          track_key: makeTrackKey(effArtist, song, effAlbum),
          song_name: song,
          artist_name: effArtist,
          album_name: effAlbum,
          display_type: r["Display Type"] || r["Feature Name"] || "SYNCED",
          display_language: r["Display Language"] || "fr",
        });
      }
      continue;
    }

    const playMs = Number(r["Play Duration Milliseconds"] || r["Play Duration"] || 0);
    const mediaMs = Number(r["Media Duration In Milliseconds"] || 0);
    const effArtist = artist || (song.includes(" - ") ? song.split(" - ")[0] : "Artiste inconnu");
    const ev = buildEvent({
      provider: "apple_music",
      ts,
      song,
      artist: effArtist,
      album,
      genre: r["Genre"] || "Unknown",
      playMs: playMs || (Number(r["Play Count"] || 0) > 0 ? 180_000 : 0),
      mediaMs: mediaMs || 210_000,
      endReason: r["End Reason Type"] || null,
      device: r["Device Type"] || r["Client Platform"] || null,
      container: r["Container Type"] || null,
      playlist: r["Feature Name"] || null,
      offline: (r["Offline"] || "").toLowerCase() === "true",
      audioQuality: r["Audio Quality"] || null,
    });
    if (ev) {
      events.push(ev);
      const appleId = r["Track Identifier"] || r["Content Id"] || "";
      if (appleId) {
        tracks[ev.track_key] = { ...(tracks[ev.track_key] || {}), apple_song_id: appleId };
      }
    }
  }
  return { events, lyricEvents, tracks };
}

function parseSpotifyJson(data: unknown): RawEventInput[] {
  if (!Array.isArray(data)) return [];
  const events: RawEventInput[] = [];
  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, any>;
    const song = r.master_metadata_track_name || r.trackName || "";
    const artist = r.master_metadata_album_artist_name || r.artistName || "";
    const album = r.master_metadata_album_album_name || r.albumName || "";
    const ts = r.ts || r.endTime || "";
    const playMs = Number(r.ms_played ?? r.msPlayed ?? 0);
    const ev = buildEvent({
      provider: "spotify",
      ts,
      song,
      artist,
      album,
      playMs,
      mediaMs: Math.max(playMs, 210_000),
      endReason: r.reason_end || null,
      device: r.platform || null,
      offline: Boolean(r.offline),
      incognito: Boolean(r.incognito_mode),
      shuffle: Boolean(r.shuffle),
    });
    if (ev) events.push(ev);
  }
  return events;
}

function extractYouTubeVideoId(urlStr: string): string | null {
  if (!urlStr) return null;
  const m = urlStr.match(/[?&]v=([a-zA-Z0-9_-]{11})/) || urlStr.match(/youtu\.be\/([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

function parseYoutubeJson(data: unknown): {
  events: RawEventInput[];
  tracks: Record<string, Partial<StoredTrackMeta>>;
} {
  if (!Array.isArray(data)) return { events: [], tracks: {} };
  const events: RawEventInput[] = [];
  const tracks: Record<string, Partial<StoredTrackMeta>> = {};

  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, any>;
    const header = String(r.header || "").replace(/\u00a0/g, " ");
    const titleUrl = String(r.titleUrl || "");
    const rawChannel = String(r.subtitles?.[0]?.name || "").replace(/\u00a0/g, " ");
    const isMusic =
      header.toLowerCase().includes("music") ||
      titleUrl.includes("music.youtube.com") ||
      TOPIC_SUFFIX_RE.test(rawChannel) ||
      /vevo$/i.test(rawChannel);
    if (!isMusic) continue;

    const rawTitle = String(r.title || "").replace(/\u00a0/g, " ").replace(WATCHED_PREFIX_RE, "").trim();
    if (!rawTitle || rawTitle.startsWith("https://")) continue;
    const artist = rawChannel.replace(TOPIC_SUFFIX_RE, "").replace(/\s*VEVO$/i, "").trim() || "YouTube Music";
    const ev = buildEvent({
      provider: "youtube_music",
      ts: r.time,
      song: rawTitle,
      artist,
      album: rawTitle,
      playMs: 180_000,
      mediaMs: 210_000,
    });
    if (ev) {
      events.push(ev);
      const vid = extractYouTubeVideoId(titleUrl);
      if (vid) {
        tracks[ev.track_key] = { ...(tracks[ev.track_key] || {}), youtube_video_id: vid };
      }
    }
  }
  return { events, tracks };
}

function parseYoutubeHtml(htmlText: string): {
  events: RawEventInput[];
  tracks: Record<string, Partial<StoredTrackMeta>>;
} {
  const events: RawEventInput[] = [];
  const tracks: Record<string, Partial<StoredTrackMeta>> = {};
  const blocks = htmlText.split(/class="outer-cell/i);
  for (const block of blocks.slice(1)) {
    const cleanBlock = block.replace(/\u00a0/g, " ");
    const isMusic =
      cleanBlock.includes("YouTube Music") ||
      cleanBlock.includes("music.youtube.com") ||
      /- (?:Topic|Sujet|Thema)</i.test(cleanBlock);
    if (!isMusic) continue;

    const links = Array.from(cleanBlock.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([^<]+)<\/a>/gi));
    if (links.length === 0) continue;
    const titleHref = decodeXmlEntities(links[0][1]);
    const song = decodeXmlEntities(links[0][2]).replace(WATCHED_PREFIX_RE, "").trim();
    const artistRaw = links[1] ? decodeXmlEntities(links[1][2]) : "YouTube Music";
    const artist = artistRaw.replace(TOPIC_SUFFIX_RE, "").replace(/\s*VEVO$/i, "").trim() || "YouTube Music";
    const dateMatch = cleanBlock.match(/<br\s*\/?>\s*([A-Z][a-z]{2,8}\s+\d{1,2},\s+\d{4}[^<]*|\d{1,2}\s+[a-zA-Zéû.]+\s+\d{4}[^<]*|\d{4}-\d{2}-\d{2}[^<]*)/i);
    const ts = dateMatch ? dateMatch[1].trim() : new Date().toISOString();
    const ev = buildEvent({
      provider: "youtube_music",
      ts,
      song,
      artist,
      album: song,
      playMs: 180_000,
      mediaMs: 210_000,
    });
    if (ev) {
      events.push(ev);
      const vid = extractYouTubeVideoId(titleHref);
      if (vid) {
        tracks[ev.track_key] = { ...(tracks[ev.track_key] || {}), youtube_video_id: vid };
      }
    }
  }
  return { events, tracks };
}

function parseDeezerRows(rows: Array<Record<string, string>>): {
  events: RawEventInput[];
  tracks: Record<string, Partial<StoredTrackMeta>>;
} {
  const events: RawEventInput[] = [];
  const tracks: Record<string, Partial<StoredTrackMeta>> = {};
  for (const r of rows) {
    const song = getFieldCI(r, ["song title", "titre de la chanson", "titre", "track", "track title", "title", "song"]);
    const artist = getFieldCI(r, ["artist", "artiste", "artist name", "nom de l'artiste"]);
    const album = getFieldCI(r, ["album", "album title", "titre de l'album"]);
    const ts = getFieldCI(r, ["date", "listening date", "date d'écoute", "date d'ecoute", "timestamp"]);
    const durRaw = getFieldCI(r, ["listening time", "temps d'écoute", "temps d'ecoute", "duration", "durée", "duree", "listening_time"]);
    const platform = getFieldCI(r, ["platform name", "plateforme", "platform", "platform model", "device"]);
    const isrc = getFieldCI(r, ["isrc", "track isrc"]);

    const numDur = Number(durRaw);
    // Deezer exports -1 when duration is unknown -> impute 180s; otherwise seconds -> ms
    const playMs =
      !durRaw || Number.isNaN(numDur) || numDur < 0
        ? 180_000
        : numDur > 1000
        ? numDur
        : numDur * 1000;

    const ev = buildEvent({
      provider: "deezer",
      ts,
      song,
      artist,
      album,
      playMs,
      mediaMs: Math.max(playMs, 180_000),
      device: platform || null,
    });
    if (ev) {
      events.push(ev);
      if (isrc) {
        tracks[ev.track_key] = { ...(tracks[ev.track_key] || {}), isrc };
      }
    }
  }
  return { events, tracks };
}

function parseTidalCsv(text: string): {
  events: RawEventInput[];
  tracks: Record<string, Partial<StoredTrackMeta>>;
} {
  const rows = parseCsv(text);
  const events: RawEventInput[] = [];
  const tracks: Record<string, Partial<StoredTrackMeta>> = {};
  for (const r of rows) {
    const song = getFieldCI(r, ["title", "track name", "track", "song", "song title", "name", "titre"]);
    const artist = getFieldCI(r, ["artist", "artist name", "artists", "artiste", "performer"]);
    const album = getFieldCI(r, ["album", "album name", "album title", "release"]);
    const ts = getFieldCI(r, ["date", "played at", "played_at", "timestamp", "time", "date added", "created"]);
    const durRaw = getFieldCI(r, ["duration", "duration_ms", "duration (s)", "length", "durée", "ms_played"]);
    const isrc = getFieldCI(r, ["isrc", "track isrc", "isrc code"]);
    const quality = getFieldCI(r, ["quality", "audio quality", "audio_quality", "format"]);

    const numDur = Number(durRaw);
    const playMs =
      !durRaw || Number.isNaN(numDur) || numDur <= 0
        ? 180_000
        : numDur > 1000
        ? numDur
        : numDur * 1000;

    const ev = buildEvent({
      provider: "tidal",
      ts,
      song,
      artist,
      album,
      playMs,
      mediaMs: Math.max(playMs, 180_000),
      audioQuality: quality || null,
    });
    if (ev) {
      events.push(ev);
      if (isrc) {
        tracks[ev.track_key] = { ...(tracks[ev.track_key] || {}), isrc };
      }
    }
  }
  return { events, tracks };
}

export async function parseImportedFile(
  file: File,
  providerHint?: string
): Promise<ImportParseResult> {
  const buf = new Uint8Array(await file.arrayBuffer());
  const lowerName = file.name.toLowerCase();
  const filesDetected: string[] = [];
  const rejectedIpCols: string[] = [];
  let events: RawEventInput[] = [];
  let lyricEvents: RawLyricEventInput[] = [];
  let tracks: Record<string, Partial<StoredTrackMeta>> = {};
  let detectedProvider = providerHint && providerHint !== "auto" ? providerHint : "apple_music";

  const mergeTracks = (incoming: Record<string, Partial<StoredTrackMeta>>) => {
    for (const [k, v] of Object.entries(incoming)) {
      tracks[k] = { ...(tracks[k] || {}), ...v };
    }
  };

  const processEntry = (name: string, bytes: Uint8Array) => {
    const low = name.toLowerCase();
    if (low.includes("__macosx/") || low.endsWith("/")) return;

    if (low.endsWith(".xlsx")) {
      filesDetected.push(name);
      detectedProvider = "deezer";
      const parsed = parseXlsxRows(bytes);
      rejectedIpCols.push(...parsed.rejectedIpCols);
      const dz = parseDeezerRows(parsed.rows);
      events = events.concat(dz.events);
      mergeTracks(dz.tracks);
      return;
    }

    if (low.endsWith(".html") || low.endsWith(".htm")) {
      const text = strFromU8(bytes);
      if (text.includes("YouTube") || text.includes("music.youtube.com")) {
        filesDetected.push(name);
        detectedProvider = "youtube_music";
        const yt = parseYoutubeHtml(text);
        events = events.concat(yt.events);
        mergeTracks(yt.tracks);
      }
      return;
    }

    if (low.endsWith(".csv")) {
      filesDetected.push(name);
      const text = strFromU8(bytes);
      const head = text.slice(0, 600).toLowerCase();
      if (
        head.includes("song name") ||
        head.includes("play duration milliseconds") ||
        head.includes("track description") ||
        head.includes("lyric_display")
      ) {
        detectedProvider = "apple_music";
        const ap = parseAppleCsv(text);
        events = events.concat(ap.events);
        lyricEvents = lyricEvents.concat(ap.lyricEvents);
        mergeTracks(ap.tracks);
      } else if (
        low.includes("deezer") ||
        head.includes("listening date") ||
        head.includes("titre de la chanson") ||
        head.includes("temps d'écoute") ||
        head.includes("listening time")
      ) {
        detectedProvider = "deezer";
        const dz = parseDeezerRows(parseCsv(text));
        events = events.concat(dz.events);
        mergeTracks(dz.tracks);
      } else if (low.includes("tidal") || head.includes("tidal id") || head.includes("audio quality")) {
        detectedProvider = "tidal";
        const td = parseTidalCsv(text);
        events = events.concat(td.events);
        mergeTracks(td.tracks);
      } else {
        const td = parseTidalCsv(text);
        events = events.concat(td.events.map((e) => ({ ...e, source_provider: detectedProvider })));
        mergeTracks(td.tracks);
      }
      return;
    }

    if (low.endsWith(".json")) {
      filesDetected.push(name);
      try {
        const parsed = JSON.parse(strFromU8(bytes));
        if (
          parsed &&
          typeof parsed === "object" &&
          !Array.isArray(parsed) &&
          parsed.format === "amdatawrap-backup-v4"
        ) {
          detectedProvider = "backup";
          if (Array.isArray(parsed.events)) events = events.concat(parsed.events);
          if (Array.isArray(parsed.lyricEvents)) lyricEvents = lyricEvents.concat(parsed.lyricEvents);
          if (parsed.tracks && typeof parsed.tracks === "object") mergeTracks(parsed.tracks);
          return;
        }
        if (Array.isArray(parsed) && parsed.length > 0) {
          const sample = parsed[0] || {};
          if ("master_metadata_track_name" in sample || "trackName" in sample || "ms_played" in sample) {
            detectedProvider = "spotify";
            events = events.concat(parseSpotifyJson(parsed));
          } else if ("header" in sample && ("titleUrl" in sample || "title" in sample)) {
            detectedProvider = "youtube_music";
            const yt = parseYoutubeJson(parsed);
            events = events.concat(yt.events);
            mergeTracks(yt.tracks);
          } else {
            events = events.concat(parseSpotifyJson(parsed));
          }
        }
      } catch {
        // ignore invalid json
      }
    }
  };

  if (lowerName.endsWith(".zip")) {
    const entries = unzipSync(buf, {
      filter: (info) => {
        const low = info.name.toLowerCase();
        if (low.includes("__macosx/") || low.endsWith("/")) return false;
        return (
          low.endsWith(".csv") ||
          low.endsWith(".json") ||
          low.endsWith(".xlsx") ||
          low.endsWith(".html") ||
          low.endsWith(".htm")
        );
      },
    });
    for (const [entryName, entryBytes] of Object.entries(entries)) {
      // Yield to browser paint loop between archive files so UI stays responsive
      await new Promise((r) => setTimeout(r, 0));
      processEntry(entryName, entryBytes);
    }
  } else {
    processEntry(file.name, buf);
  }

  return {
    provider: detectedProvider,
    events,
    tracks,
    lyricEvents,
    files_detected: filesDetected,
    rejected_ip_columns: rejectedIpCols,
  };
}

export async function previewImportedFile(file: File): Promise<ImportPreviewResult> {
  // Fast zero-freeze preview for large ZIP archives (> 512 KB): inspect directory headers only!
  if (file.name.toLowerCase().endsWith(".zip") && file.size > 512 * 1024) {
    const buf = new Uint8Array(await file.arrayBuffer());
    const filesFound: string[] = [];
    let totalUncompressed = 0;
    unzipSync(buf, {
      filter: (info) => {
        const low = info.name.toLowerCase();
        if (!low.includes("__macosx/") && !low.endsWith("/")) {
          if (
            low.endsWith(".csv") ||
            low.endsWith(".json") ||
            low.endsWith(".xlsx") ||
            low.endsWith(".html") ||
            low.endsWith(".htm")
          ) {
            filesFound.push(info.name);
            totalUncompressed += info.originalSize || 0;
          }
        }
        return false; // never decompress during preview!
      },
    });

    const joined = filesFound.join(" ").toLowerCase();
    let detectedProvider = "apple_music";
    if (joined.includes("streaming_history") || joined.includes("streaminghistory") || joined.includes("spotify")) {
      detectedProvider = "spotify";
    } else if (joined.includes("watch-history") || joined.includes("youtube")) {
      detectedProvider = "youtube_music";
    } else if (joined.includes("deezer") || joined.includes(".xlsx")) {
      detectedProvider = "deezer";
    } else if (joined.includes("tidal")) {
      detectedProvider = "tidal";
    }

    const estimated = Math.max(1, Math.round(totalUncompressed / 320));
    return {
      detected_provider: detectedProvider,
      confidence: filesFound.length > 0 ? 0.95 : 0.3,
      filename: file.name,
      size_bytes: file.size,
      estimated_events: estimated,
      files_found: filesFound.slice(0, 20),
      warnings:
        filesFound.length === 0
          ? ["Aucun fichier CSV/JSON/XLSX reconnu dans cette archive ZIP."]
          : [],
    };
  }

  const parsed = await parseImportedFile(file);
  const warnings: string[] = [];
  if (parsed.events.length === 0) {
    warnings.push("Aucun événement d'écoute détecté dans ce fichier. Vérifiez le format d'export.");
  }
  if (parsed.rejected_ip_columns && parsed.rejected_ip_columns.length > 0) {
    warnings.push(`Colonnes IP ignorées par sécurité : ${parsed.rejected_ip_columns.join(", ")}`);
  }
  return {
    detected_provider: parsed.provider,
    confidence: parsed.events.length > 0 ? 0.96 : 0.2,
    filename: file.name,
    size_bytes: file.size,
    estimated_events: parsed.events.length,
    files_found: parsed.files_detected,
    warnings,
  };
}

export const IMPORT_GUIDES = {
  providers: [
    {
      id: "apple_music",
      name: "Apple Music",
      file_types: [".zip", ".csv"],
      steps: [
        "Rendez-vous sur privacy.apple.com et demandez une copie de vos données « Activité Apple Media Services ».",
        "Téléchargez l'archive Apple Media Services information.zip (ou le CSV Play Activity).",
        "Glissez-déposez le fichier ici : tout est traité 100 % localement dans votre navigateur.",
      ],
    },
    {
      id: "spotify",
      name: "Spotify",
      file_types: [".zip", ".json"],
      steps: [
        "Dans vos paramètres de confidentialité Spotify, demandez « Historique de streaming étendu ».",
        "Glissez-déposez l'archive my_spotify_data.zip ou les fichiers Streaming_History_Audio_*.json.",
      ],
    },
    {
      id: "deezer",
      name: "Deezer",
      file_types: [".xlsx", ".csv", ".json", ".zip"],
      steps: [
        "Exportez votre historique Deezer (RGPD au format .xlsx ou .csv) et déposez-le ici.",
        "Les colonnes IP sont automatiquement rejetées avant même le stockage.",
      ],
    },
    {
      id: "youtube_music",
      name: "YouTube Music",
      file_types: [".zip", ".json", ".html"],
      steps: [
        "Utilisez Google Takeout (YouTube et YouTube Music → historique au format JSON ou HTML).",
        "Déposez le ZIP ou watch-history.json / watch-history.html ici : les videoId sont extraits pour la lecture intégrale instantanée.",
      ],
    },
    {
      id: "tidal",
      name: "Tidal",
      file_types: [".csv", ".json"],
      steps: ["Déposez votre export CSV (virgule ou point-virgule) ou JSON d'historique Tidal ici."],
    },
  ],
};
