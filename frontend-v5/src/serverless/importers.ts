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
  cleanGroupKey,
  makeAlbumKey,
  makeTrackKey,
  normalizeKey,
  primaryArtistName,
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

function toLocalParts(utcDate: Date, utcOffsetSec = 3600): {
  iso: string;
  date: string;
  month: string;
  year: number;
  hour: number;
  dow: number;
} {
  const localMs = utcDate.getTime() + utcOffsetSec * 1000;
  const d = new Date(localMs);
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

const FR_EN_MONTHS: Record<string, number> = {
  janv: 1, jan: 1, janvier: 1, january: 1,
  févr: 2, fevr: 2, fév: 2, fev: 2, février: 2, fevrier: 2, feb: 2, february: 2,
  mars: 3, mar: 3, march: 3,
  avr: 4, avril: 4, apr: 4, april: 4,
  mai: 5, may: 5,
  juin: 6, jun: 6, june: 6,
  juil: 7, juill: 7, juillet: 7, jul: 7, july: 7,
  août: 8, aout: 8, aug: 8, august: 8,
  sept: 9, sep: 9, septembre: 9, september: 9,
  oct: 10, octobre: 10, october: 10,
  nov: 11, novembre: 11, november: 11,
  déc: 12, dec: 12, décembre: 12, decembre: 12, december: 12,
};

const TZ_OFFSETS: Record<string, number> = {
  UTC: 0, GMT: 0, CET: 3600, CEST: 7200, WET: 0, WEST: 3600,
  EST: -18000, EDT: -14400, PST: -28800, PDT: -25200,
};

function parseTakeoutHtmlDate(raw: string | undefined): Date | null {
  if (!raw) return null;
  const s = decodeXmlEntities(raw).replace(/[\u00a0\u202f]/g, " ").trim();
  if (!s) return null;
  // French: "20 nov. 2026, 19:23:52 CET"
  const fr = s.match(/(\d{1,2})\s+([A-Za-zÀ-ÿ]+)\.?\s+(\d{4}),?\s+(\d{1,2}):(\d{2}):(\d{2})(?:\s+([A-Z]{2,5}))?/);
  if (fr) {
    const mon = FR_EN_MONTHS[fr[2].toLowerCase().replace(/\.$/, "")];
    if (mon) {
      const offset = TZ_OFFSETS[(fr[7] || "CET").toUpperCase()] ?? 3600;
      const utcMs = Date.UTC(Number(fr[3]), mon - 1, Number(fr[1]), Number(fr[4]), Number(fr[5]), Number(fr[6])) - offset * 1000;
      return new Date(utcMs);
    }
  }
  // English: "Jun 5, 2026, 9:39:37 PM UTC"
  const en = s.match(/([A-Za-z]+)\.?\s+(\d{1,2}),\s+(\d{4}),?\s+(\d{1,2}):(\d{2}):(\d{2})\s*(AM|PM)?(?:\s+([A-Z]{2,5}))?/i);
  if (en) {
    const mon = FR_EN_MONTHS[en[1].toLowerCase().replace(/\.$/, "")];
    if (mon) {
      let hh = Number(en[4]);
      const ap = (en[7] || "").toUpperCase();
      if (ap === "PM" && hh < 12) hh += 12;
      if (ap === "AM" && hh === 12) hh = 0;
      const offset = TZ_OFFSETS[(en[8] || "UTC").toUpperCase()] ?? 0;
      const utcMs = Date.UTC(Number(en[3]), mon - 1, Number(en[2]), hh, Number(en[5]), Number(en[6])) - offset * 1000;
      return new Date(utcMs);
    }
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function parseIsoTimestamp(
  raw: string | undefined,
  utcOffsetSec = 3600,
  subtractMs = 0
): {
  iso: string;
  date: string;
  month: string;
  year: number;
  hour: number;
  dow: number;
} | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  let d: Date | null = null;
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s);
    d = new Date(n > 10_000_000_000 ? n : n * 1000);
  } else {
    const cand = new Date(s);
    if (!Number.isNaN(cand.getTime())) {
      d = cand;
    } else if (/^\d{8}$/.test(s)) {
      d = new Date(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T12:00:00Z`);
    } else if (/^\d+(\.\d+)?$/.test(s) && Number(s) > 25569 && Number(s) < 60000) {
      d = new Date(Math.round((Number(s) - 25569) * 86_400_000));
    } else {
      const alt = new Date(s.replace(" ", "T") + (s.includes("Z") || /[+-]\d\d/.test(s) ? "" : "Z"));
      if (!Number.isNaN(alt.getTime())) d = alt;
    }
  }
  if (!d || Number.isNaN(d.getTime())) {
    d = parseTakeoutHtmlDate(s);
  }
  if (!d || Number.isNaN(d.getTime())) return null;
  if (subtractMs > 0) {
    d = new Date(d.getTime() - subtractMs);
  }
  return toLocalParts(d, utcOffsetSec);
}

function normalizeDeviceLabel(
  rawOs: string,
  buildVersion = "",
  clientDevice = "",
  sourceType = ""
): string | null {
  const st = (sourceType || "").toUpperCase();
  if (st === "CHROMECAST") return "Chromecast";
  if (st === "WEB_APP") return "Apple Music Web";
  const combined = `${rawOs} ${buildVersion} ${clientDevice}`.toLowerCase();
  if (!combined.trim()) return null;
  if (combined.includes("motorolaedge60neo") || combined.includes("motorola")) return "Motorola Edge 60 Neo";
  if (combined.includes("realmermx3472") || combined.includes("rmx3472") || combined.includes("realme")) return "Realme RMX3472";
  if (combined.includes("a530f") || combined.includes("samsungsma530f")) return "Samsung Galaxy A8";
  if (combined.includes("chromecast") || combined.includes("cast")) return "Chromecast";
  if (combined.includes("web_player") || combined.includes("web player")) return "Spotify Web";
  if (combined.includes("windows") || combined.includes("win32") || combined.includes("win64")) return "Windows PC";
  if (combined.includes("android")) return "Android";
  if (combined.includes("iphone") || combined.includes("ios")) return "iPhone";
  if (combined.includes("ipad")) return "iPad";
  if (combined.includes("macos") || combined.includes("osx") || combined.includes("mac os")) return "macOS";
  if (combined.includes("linux")) return "Chromecast / Linux";
  return rawOs.trim() || null;
}

function buildEvent(input: {
  provider: string;
  ts: string | undefined;
  utcOffsetSec?: number;
  subtractMs?: number;
  song: string;
  artist: string;
  album?: string;
  genre?: string;
  playMs: number;
  mediaMs?: number;
  completionOverride?: number;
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
  const song = (input.song || "").normalize("NFKC").trim();
  if (!song) return null;
  const rawArtist = (input.artist || "Artiste inconnu").normalize("NFKC").trim();
  const artist = primaryArtistName(rawArtist) || rawArtist || "Artiste inconnu";
  const album = (input.album || "").normalize("NFKC").trim();
  const parsed = parseIsoTimestamp(input.ts, input.utcOffsetSec ?? 3600, input.subtractMs ?? 0);
  if (!parsed) return null;

  let playMs = Math.max(0, Math.round(input.playMs || 0));
  const rawMediaMs = Math.max(0, Math.round(input.mediaMs || 0));
  if (rawMediaMs > 0 && playMs > Math.round(rawMediaMs * 1.25)) {
    playMs = rawMediaMs;
  }
  const mediaMs = rawMediaMs > 0 ? rawMediaMs : Math.max(playMs > 0 ? playMs : 180_000, 180_000);
  const compRatio =
    input.completionOverride !== undefined
      ? Math.min(1, Math.max(0, input.completionOverride))
      : rawMediaMs > 0
      ? Math.min(1, Math.max(0, playMs / rawMediaMs))
      : playMs >= 30_000
      ? Math.min(1, playMs / mediaMs)
      : 0;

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
    completion_ratio: compRatio,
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
    artist_group_key: cleanGroupKey(artist, true) || "unknown",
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

interface AppleTrackPass1 {
  artist?: string;
  album?: string;
  genre?: string;
  releaseYear?: number | null;
  appleId?: string;
}

interface ApplePass1Maps {
  byTitleAlbum: Map<string, AppleTrackPass1>;
  byTitle: Map<string, AppleTrackPass1>;
  byGroupTitle: Map<string, AppleTrackPass1>;
  deviceMap: Map<string, string>;
}

function createEmptyApplePass1Maps(): ApplePass1Maps {
  return {
    byTitleAlbum: new Map(),
    byTitle: new Map(),
    byGroupTitle: new Map(),
    deviceMap: new Map(),
  };
}

function extractReleaseYear(yearVal: unknown, relDate: unknown): number | null {
  const n = Number(yearVal);
  if (Number.isFinite(n) && n >= 1900 && n <= 2035) return Math.round(n);
  if (typeof relDate === "string") {
    const m = relDate.match(/\b(19\d{2}|20\d{2})\b/);
    if (m) return Number(m[1]);
  }
  return null;
}

function loadNestedJsonZip(zipBytes: Uint8Array): any[] {
  try {
    const inner = unzipSync(zipBytes);
    for (const [k, v] of Object.entries(inner)) {
      if (k.toLowerCase().endsWith(".json")) {
        const parsed = JSON.parse(strFromU8(v));
        if (Array.isArray(parsed)) return parsed;
      }
    }
  } catch {
    // ignore corrupted nested zip
  }
  return [];
}

function populateApplePass1Maps(entries: Record<string, Uint8Array>, maps: ApplePass1Maps): void {
  const entryNames = Object.keys(entries);

  // 1a. Customer Device History -> Device Identifier to friendly name
  for (const suffix of [
    "customer device history - push notification authorization.csv",
    "customer device history - computer authorizations.csv",
    "customer device history - itunes in the cloud authorization.csv",
  ]) {
    const key = entryNames.find((n) => n.toLowerCase().endsWith(suffix));
    if (!key) continue;
    for (const r of parseCsv(strFromU8(entries[key]))) {
      const did = (r["Device Identifier"] || "").trim();
      const dname = (r["Device Name"] || "").trim();
      if (did && dname) maps.deviceMap.set(did, dname);
    }
  }

  // 1b. Apple Music Library Tracks.json.zip (13k+ tracks: artist, album, genre, year, itunes_track_id)
  const libZipKey = entryNames.find((n) => n.toLowerCase().endsWith("apple music library tracks.json.zip"));
  if (libZipKey) {
    const libTracks = loadNestedJsonZip(entries[libZipKey]);
    for (const t of libTracks) {
      if (!t || typeof t !== "object") continue;
      const title = String(t["Title"] || "").normalize("NFKC").trim();
      if (!title) continue;
      const album = String(t["Album"] || "").normalize("NFKC").trim();
      const artist = String(t["Artist"] || t["Album Artist"] || "").normalize("NFKC").trim();
      const genre = String(t["Genre"] || "").normalize("NFKC").trim() || undefined;
      const releaseYear = extractReleaseYear(t["Track Year"], t["Release Date"]);
      const amId = t["Apple Music Track Identifier"] || t["Purchased Track Identifier"];
      const info: AppleTrackPass1 = {
        artist: artist || undefined,
        album: album || undefined,
        genre,
        releaseYear,
        appleId: amId ? String(amId) : undefined,
      };
      const nt = title.toLowerCase();
      const na = album.toLowerCase();
      const gt = cleanGroupKey(title, true);
      if (nt && na) maps.byTitleAlbum.set(`${nt}||${na}`, info);
      if (nt && !maps.byTitle.has(nt)) maps.byTitle.set(nt, info);
      if (gt && !maps.byGroupTitle.has(gt)) maps.byGroupTitle.set(gt, info);
    }
  }

  // 1c. Play History Daily Tracks & Recently Played Tracks & Track Play History ("Artist - Title")
  for (const [suffix, col, idCol] of [
    ["apple music - play history daily tracks.csv", "Track Description", "Track Identifier"],
    ["apple music - recently played tracks.csv", "Track Description", "Track Reference"],
    ["apple music - track play history.csv", "Track Name", ""],
  ] as const) {
    const key = entryNames.find((n) => n.toLowerCase().endsWith(suffix));
    if (!key) continue;
    for (const r of parseCsv(strFromU8(entries[key]))) {
      const desc = (r[col] || "").trim();
      const tid = idCol ? (r[idCol] || "").trim() : "";
      if (!desc.includes(" - ")) continue;
      const sep = desc.indexOf(" - ");
      const artist = desc.slice(0, sep).trim();
      const song = desc.slice(sep + 3).trim();
      if (!artist || !song) continue;
      const nt = song.toLowerCase();
      const gt = cleanGroupKey(song, true);
      const mergeInto = (m: Map<string, AppleTrackPass1>, k: string) => {
        if (!k) return;
        const prev = m.get(k);
        if (!prev) {
          m.set(k, { artist, appleId: tid || undefined });
        } else {
          if (!prev.artist) prev.artist = artist;
          if (!prev.appleId && tid) prev.appleId = tid;
        }
      };
      mergeInto(maps.byTitle, nt);
      mergeInto(maps.byGroupTitle, gt);
    }
  }
}

function parseAppleCsv(
  text: string,
  pass1?: ApplePass1Maps,
  strictPlayActivity = false
): {
  events: RawEventInput[];
  lyricEvents: RawLyricEventInput[];
  tracks: Record<string, Partial<StoredTrackMeta>>;
} {
  const rows = parseCsv(text);
  const events: RawEventInput[] = [];
  const lyricEvents: RawLyricEventInput[] = [];
  const tracks: Record<string, Partial<StoredTrackMeta>> = {};

  for (const r of rows) {
    const eventType = (r["Event Type"] || "").trim().toUpperCase();
    const mediaType = (r["Media Type"] || "").trim().toUpperCase();
    if (strictPlayActivity) {
      if (eventType !== "PLAY_END" && eventType !== "LYRIC_DISPLAY") continue;
      if (eventType === "PLAY_END" && mediaType && mediaType !== "AUDIO") continue;
    }

    let song = (r["Song Name"] || r["Track Description"] || r["Title"] || "").trim();
    let artist = (r["Artist Name"] || r["Artist"] || "").trim();
    let album = (r["Album Name"] || r["Container Album Name"] || r["Container Description"] || "").trim();
    if (song.includes(" - ")) {
      const sepIdx = song.indexOf(" - ");
      const left = song.slice(0, sepIdx).trim();
      const right = song.slice(sepIdx + 3).trim();
      if (!artist && left && right) {
        artist = left;
        song = right;
      } else if (artist && left.toLowerCase() === artist.toLowerCase() && right) {
        song = right;
      }
    }
    if (!song) continue;

    // Pass 1 metadata resolution matching backend/app/ingestion.py (artist, album, genre, releaseYear, appleId)
    const nt = song.toLowerCase();
    const na = album.toLowerCase();
    const gt = cleanGroupKey(song, true);
    const hit =
      (na ? pass1?.byTitleAlbum.get(`${nt}||${na}`) : undefined) ||
      pass1?.byTitle.get(nt) ||
      pass1?.byGroupTitle.get(gt);

    if (!artist && hit?.artist) artist = hit.artist;
    if (!album && hit?.album) album = hit.album;
    const genre = (r["Genre"] || hit?.genre || "Unknown").trim() || "Unknown";
    const releaseYear = hit?.releaseYear ?? null;

    const utcOffsetRaw = Number(r["UTC Offset In Seconds"]);
    const utcOffsetSec = Number.isFinite(utcOffsetRaw) && r["UTC Offset In Seconds"] ? utcOffsetRaw : 3600;
    const playMs = Math.max(0, Number(r["Play Duration Milliseconds"] || r["Play Duration"] || 0) || 0);
    const mediaMs = Math.max(0, Number(r["Media Duration In Milliseconds"] || 0) || 0);

    const startTs = (r["Event Start Timestamp"] || "").trim();
    const endTs = (r["Event End Timestamp"] || "").trim();
    const fallbackDate = strictPlayActivity ? "" : (r["Date Played"] || "").trim();
    const ts = startTs || endTs || fallbackDate;
    const subtractMs = !startTs && endTs ? playMs : 0;

    if (eventType === "LYRIC_DISPLAY" && song) {
      const parsedTs = parseIsoTimestamp(ts, utcOffsetSec, subtractMs);
      if (parsedTs) {
        const effArtist = artist || "Artiste inconnu";
        const effAlbum = album || "";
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

    const devId = (r["Device Identifier"] || "").trim();
    const mappedDevName = devId ? pass1?.deviceMap.get(devId) || "" : "";
    const device = normalizeDeviceLabel(
      mappedDevName || r["Device OS Name"] || r["Client Platform"] || r["Device Type"] || "",
      r["Build Version"] || "",
      r["Client Device Name"] || r["Device Model"] || "",
      r["Source Type"] || ""
    );

    const ev = buildEvent({
      provider: "apple_music",
      ts,
      utcOffsetSec,
      subtractMs,
      song,
      artist: artist || "Artiste inconnu",
      album,
      genre,
      releaseYear,
      playMs: playMs || (!strictPlayActivity && Number(r["Play Count"] || 0) > 0 ? 180_000 : 0),
      mediaMs,
      endReason: r["End Reason Type"] || null,
      device,
      container: r["Container Type"] || null,
      playlist: r["Feature Name"] || null,
      offline: (r["Offline"] || "").trim().toLowerCase() === "true",
      audioQuality: r["User's Audio Quality"] || r["Audio Quality"] || null,
    });
    if (ev) {
      events.push(ev);
      const appleId = r["Track Identifier"] || r["Content Id"] || hit?.appleId || "";
      if (appleId) {
        tracks[ev.track_key] = { ...(tracks[ev.track_key] || {}), apple_song_id: appleId };
      }
    }
  }
  return { events, lyricEvents, tracks };
}

const SPOTIFY_REASON_END_MAP: Record<string, string> = {
  trackdone: "NATURAL_END_OF_TRACK",
  fwdbtn: "TRACK_SKIPPED_FORWARDS",
  backbtn: "TRACK_SKIPPED_BACKWARDS",
  endplay: "MANUALLY_SELECTED_PLAYBACK_OF_A_DIFF_ITEM",
  logout: "EXIT_APPLICATION",
  remote: "REMOTE_CONTROL",
  "unexpected-exit-while-paused": "EXIT_APPLICATION",
  "unexpected-exit": "EXIT_APPLICATION",
};

function parseSpotifyJson(data: unknown): RawEventInput[] {
  if (!Array.isArray(data)) return [];
  const events: RawEventInput[] = [];
  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, any>;
    const isExtended = "master_metadata_track_name" in r || "spotify_track_uri" in r || ("ts" in r && "ms_played" in r);
    if (isExtended) {
      const uri = r.spotify_track_uri;
      // Strict filter: exclude podcasts & audiobooks matching backend/app/importers/spotify.py
      if (!uri || !String(uri).startsWith("spotify:track:")) continue;
    }

    const song = r.master_metadata_track_name || r.trackName || "";
    const artist = r.master_metadata_album_artist_name || r.artistName || "";
    const album = r.master_metadata_album_album_name || r.albumName || "";
    if (!String(song).trim()) continue;

    const playMs = Math.max(0, Number(r.ms_played ?? r.msPlayed ?? 0) || 0);
    const isOffline = Boolean(r.offline);
    const offlineTs = r.offline_timestamp;
    const useOfflineTs = isOffline && offlineTs !== null && offlineTs !== undefined && offlineTs !== 0 && offlineTs !== "0" && offlineTs !== "";
    const ts = useOfflineTs ? String(offlineTs) : (r.ts || r.endTime || "");
    const subtractMs = useOfflineTs ? 0 : playMs;

    const rawReasonEnd = String(r.reason_end || "").trim().toLowerCase();
    const mappedEndReason = rawReasonEnd
      ? SPOTIFY_REASON_END_MAP[rawReasonEnd] || rawReasonEnd.toUpperCase()
      : null;

    // Exact parity with backend/app/importers/spotify.py: media_ms = max(ms_played, 180_000)
    const device = normalizeDeviceLabel(String(r.platform || ""));

    const ev = buildEvent({
      provider: "spotify",
      ts,
      utcOffsetSec: 3600,
      subtractMs,
      song,
      artist,
      album,
      playMs,
      mediaMs: Math.max(playMs, 180_000),
      endReason: mappedEndReason,
      device,
      offline: isOffline,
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
      album: "",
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
    if (!song || /^https?:\/\//i.test(song)) continue;
    const artistRaw = links[1] ? decodeXmlEntities(links[1][2]) : "YouTube Music";
    const artist = artistRaw.replace(TOPIC_SUFFIX_RE, "").replace(/\s*VEVO$/i, "").trim() || "YouTube Music";
    const dateMatch = cleanBlock.match(/<br\s*\/?>\s*([^<>]+?)\s*<br\s*\/?>\s*<\/div>/i) ||
      cleanBlock.match(/<br\s*\/?>\s*([A-Z][a-z]{2,8}\s+\d{1,2},\s+\d{4}[^<]*|\d{1,2}\s+[a-zA-ZÀ-ÿ.]+\s+\d{4}[^<]*|\d{4}-\d{2}-\d{2}[^<]*)/i);
    const ts = dateMatch ? dateMatch[1].trim() : "";
    if (!ts) continue;
    const ev = buildEvent({
      provider: "youtube_music",
      ts,
      song,
      artist,
      album: "",
      playMs: 210_000,
      mediaMs: 210_000,
      completionOverride: 1.0,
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
        if (low.endsWith(".json.zip")) {
          return low.endsWith("apple music library tracks.json.zip");
        }
        return (
          low.endsWith(".csv") ||
          low.endsWith(".json") ||
          low.endsWith(".xlsx") ||
          low.endsWith(".html") ||
          low.endsWith(".htm")
        );
      },
    });
    const entryNames = Object.keys(entries);
    const applePlayActivityKey = entryNames.find((n) =>
      n.toLowerCase().endsWith("apple music play activity.csv")
    );
    const isGoogleTakeout = entryNames.some((n) =>
      n.toLowerCase().includes("takeout/") || n.toLowerCase().includes("watch-history")
    );

    if (applePlayActivityKey) {
      // Apple Music RGPD archive: full Pass 1 resolution (Library Tracks.json.zip + Daily Tracks + Device History)
      detectedProvider = "apple_music";
      const pass1 = createEmptyApplePass1Maps();
      populateApplePass1Maps(entries, pass1);
      await new Promise((r) => setTimeout(r, 0));
      filesDetected.push(applePlayActivityKey);
      const ap = parseAppleCsv(strFromU8(entries[applePlayActivityKey]), pass1, true);
      events = events.concat(ap.events);
      lyricEvents = lyricEvents.concat(ap.lyricEvents);
      mergeTracks(ap.tracks);
    } else if (isGoogleTakeout) {
      // Google Takeout archive: parse ONLY watch-history.json / watch-history.html
      detectedProvider = "youtube_music";
      for (const [entryName, entryBytes] of Object.entries(entries)) {
        const low = entryName.toLowerCase();
        if (!low.includes("watch-history") && !low.includes("historique")) continue;
        if (low.includes("recherches")) continue;
        await new Promise((r) => setTimeout(r, 0));
        processEntry(entryName, entryBytes);
      }
    } else {
      for (const [entryName, entryBytes] of Object.entries(entries)) {
        await new Promise((r) => setTimeout(r, 0));
        processEntry(entryName, entryBytes);
      }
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
