/**
 * AMDataWrap Shared Cache Worker (0 EUR/month strict architecture).
 *
 * Security & 0 EUR guarantees:
 * 1. Private R2 bucket accessed ONLY via Worker binding (no r2.dev, no S3 keys in client).
 * 2. Shared revocable token (X-AMDW-Token) required for private friends-circle access.
 * 3. Write-Once immutability (R2.head() + etagDoesNotMatch: '*') -> HTTP 409 on overwrite.
 * 4. Strict payload validation:
 *    - covers: WebP binary signature (RIFF....WEBP), max 250 KB
 *    - meta / tracks: valid JSON object, max 50 KB
 * 5. Hard D1 Free circuit breaker: refuses writes (HTTP 507) at 9.0 GB or 900,000 writes/month.
 * 6. Zero R2 LIST operations (never exposes listing routes).
 */

export interface Env {
  CACHE_BUCKET: R2Bucket;
  STATS_DB: D1Database;
  SHARED_CACHE_TOKEN?: string;
  MAX_STORAGE_BYTES?: string;
  MAX_MONTHLY_WRITES?: string;
}

const MAX_WEBP_BYTES = 250 * 1024; // 250 KB
const MAX_JSON_BYTES = 50 * 1024;  // 50 KB
const DEFAULT_MAX_STORAGE = 9_000_000_000; // 9.0 GB (10% margin under 10 GB free tier)
const DEFAULT_MAX_MONTHLY_WRITES = 900_000; // 10% margin under 1M Class A writes/month

const ALLOWED_TYPES = new Set(["covers", "meta", "tracks"]);
const SAFE_KEY_RE = /^[a-z0-9/_-]{4,160}\.(webp|json)$/;

const ALLOWED_IMAGE_HOSTS = [
  /\.mzstatic\.com$/i,
  /^coverartarchive\.org$/i,
  /\.archive\.org$/i,
  /\.dzcdn\.net$/i,
  /^i\.scdn\.co$/i,
  /^lh3\.googleusercontent\.com$/i,
  /^resources\.tidal\.com$/i,
  /^upload\.wikimedia\.org$/i,
];

function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get("Origin") || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "X-AMDW-Token, Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function withCors(request: Request, response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(corsHeaders(request))) {
    headers.set(k, v);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function isAllowedImageUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:") return null;
    if (!ALLOWED_IMAGE_HOSTS.some((re) => re.test(parsed.hostname))) return null;
    return parsed;
  } catch {
    return null;
  }
}

function currentYearMonth(): string {
  return new Date().toISOString().slice(0, 7); // YYYY-MM
}

function isWebpMagic(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 12) return false;
  const u8 = new Uint8Array(buf, 0, 12);
  // "RIFF" (0..3) and "WEBP" (8..11)
  return (
    u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 &&
    u8[8] === 0x57 && u8[9] === 0x45 && u8[10] === 0x42 && u8[11] === 0x50
  );
}

function checkToken(request: Request, env: Env): boolean {
  const expected = (env.SHARED_CACHE_TOKEN || "").trim();
  if (!expected) return true;
  const provided = (request.headers.get("X-AMDW-Token") || "").trim();
  if (provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ provided.charCodeAt(i);
  }
  return diff === 0;
}

function parseAssetRoute(pathname: string): { type: string; r2Key: string } | null {
  // Expected: /v1/asset/{type}/{key...}
  const match = pathname.match(/^\/v1\/asset\/(covers|meta|tracks)\/(.+)$/);
  if (!match) return null;
  const type = match[1];
  const subKey = match[2];
  if (!ALLOWED_TYPES.has(type) || !SAFE_KEY_RE.test(subKey) || subKey.includes("..")) {
    return null;
  }
  if (type === "covers" && !subKey.endsWith(".webp")) return null;
  if ((type === "meta" || type === "tracks") && !subKey.endsWith(".json")) return null;
  return { type, r2Key: `v1/${type}/${subKey}` };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    const res = await handleRequest(request, env);
    return withCors(request, res);
  },
};

async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);

  if (url.pathname === "/health") {
    return Response.json({ status: "ok", service: "amdatawrap-cache", cors: true });
  }

  if (!checkToken(request, env)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Optional CORS-safe artwork proxy for standalone WebGL textures (allowlisted CDNs only)
  if (url.pathname === "/v1/proxy/image" && request.method === "GET") {
    const targetRaw = url.searchParams.get("url") || "";
    const targetUrl = isAllowedImageUrl(targetRaw);
    if (!targetUrl) {
      return Response.json({ error: "Disallowed image host" }, { status: 400 });
    }
    const upstream = await fetch(targetUrl.toString(), {
      headers: { "User-Agent": "AMDataWrap-CacheWorker/1.0" },
    });
    if (!upstream.ok) {
      return new Response(null, { status: upstream.status });
    }
    const headers = new Headers();
    headers.set("Content-Type", upstream.headers.get("Content-Type") || "image/jpeg");
    headers.set("Cache-Control", "public, max-age=604800");
    return new Response(upstream.body, { status: 200, headers });
  }

  // YouTube Music full-track videoId resolver (InnerTube WEB_REMIX, no API key required)
  if (url.pathname === "/v1/ytmusic/search" && request.method === "GET") {
    const song = (url.searchParams.get("song") || "").trim();
    const artist = (url.searchParams.get("artist") || "").trim();
    const album = (url.searchParams.get("album") || "").trim();
    if (!song) {
      return Response.json({ error: "Missing song parameter" }, { status: 400 });
    }
    const found = await searchYouTubeMusic(song, artist, album);
    if (!found) {
      return Response.json({ ok: false, video_id: null }, { status: 404 });
    }
    return Response.json({ ok: true, ...found }, { status: 200 });
  }

  // CORS-free track metadata & artwork search (iTunes -> Deezer) for browser standalone mode
  if (url.pathname === "/v1/meta/search" && request.method === "GET") {
    const song = (url.searchParams.get("song") || "").trim();
    const artist = (url.searchParams.get("artist") || "").trim();
    if (!song) {
      return Response.json({ error: "Missing song parameter" }, { status: 400 });
    }
    const term =
      artist && song.toLowerCase().startsWith(artist.toLowerCase())
        ? song
        : `${artist} ${song}`.trim();
    try {
      const itunesRes = await fetch(
        `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=3`,
        { headers: { "User-Agent": "AMDataWrap-CacheWorker/1.0" } }
      );
      if (itunesRes.ok) {
        const data = (await itunesRes.json()) as any;
        const hit = Array.isArray(data?.results) ? data.results[0] : null;
        if (hit) {
          return Response.json({
            ok: true,
            source: "itunes-worker",
            artwork_url:
              typeof hit.artworkUrl100 === "string"
                ? hit.artworkUrl100.replace("100x100bb", "600x600bb")
                : null,
            preview_url: typeof hit.previewUrl === "string" ? hit.previewUrl : null,
            release_year:
              typeof hit.releaseDate === "string" ? Number(hit.releaseDate.slice(0, 4)) || null : null,
            genre: typeof hit.primaryGenreName === "string" ? hit.primaryGenreName : null,
            duration_ms: typeof hit.trackTimeMillis === "number" ? hit.trackTimeMillis : null,
          });
        }
      }
    } catch {
      // fall through to Deezer
    }

    try {
      const dzRes = await fetch(
        `https://api.deezer.com/search?q=${encodeURIComponent(term)}&limit=3`,
        { headers: { "User-Agent": "AMDataWrap-CacheWorker/1.0" } }
      );
      if (dzRes.ok) {
        const dz = (await dzRes.json()) as any;
        const hit = Array.isArray(dz?.data) ? dz.data[0] : null;
        if (hit) {
          return Response.json({
            ok: true,
            source: "deezer-worker",
            artwork_url: hit.album?.cover_big || hit.album?.cover_medium || null,
            preview_url: hit.preview || null,
            release_year: null,
            genre: null,
            duration_ms: typeof hit.duration === "number" ? hit.duration * 1000 : null,
          });
        }
      }
    } catch {
      // ignore
    }
    return Response.json({ ok: false }, { status: 404 });
  }

  const parsed = parseAssetRoute(url.pathname);
  if (!parsed) {
    return Response.json({ error: "Invalid asset path" }, { status: 400 });
  }

  const { type, r2Key } = parsed;

  // -----------------------------------------------------------------------
  // GET /v1/asset/{type}/{key} -> Read-Through from R2
  // -----------------------------------------------------------------------
  if (request.method === "GET") {
    const obj = await env.CACHE_BUCKET.get(r2Key);
    if (!obj) {
      return new Response(null, { status: 404 });
    }
    const headers = new Headers();
    obj.writeHttpMetadata(headers);
    headers.set("ETag", obj.httpEtag);
    headers.set("Cache-Control", "public, max-age=2592000, immutable");
    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", type === "covers" ? "image/webp" : "application/json; charset=utf-8");
    }
    return new Response(obj.body, { status: 200, headers });
  }

    // -----------------------------------------------------------------------
    // PUT /v1/asset/{type}/{key} -> Write-Once Populate-on-Miss with 0 EUR guard
    // -----------------------------------------------------------------------
    if (request.method === "PUT") {
      const maxStorage = Number(env.MAX_STORAGE_BYTES || DEFAULT_MAX_STORAGE);
      const maxMonthlyWrites = Number(env.MAX_MONTHLY_WRITES || DEFAULT_MAX_MONTHLY_WRITES);
      const ym = currentYearMonth();

      // 1. Immutability check (Class B head before any write)
      const existing = await env.CACHE_BUCKET.head(r2Key);
      if (existing) {
        return Response.json({ error: "Already exists (write-once)" }, { status: 409 });
      }

      // 2. Strict 0 EUR D1 quota check
      const globalRow = await env.STATS_DB.prepare(
        "SELECT total_bytes FROM global_stats WHERE id = 1"
      ).first<{ total_bytes: number }>();
      const monthRow = await env.STATS_DB.prepare(
        "SELECT write_count FROM monthly_writes WHERE year_month = ?"
      )
        .bind(ym)
        .first<{ write_count: number }>();

      const currentBytes = Number(globalRow?.total_bytes ?? 0);
      const currentWrites = Number(monthRow?.write_count ?? 0);
      if (currentBytes >= maxStorage || currentWrites >= maxMonthlyWrites) {
        return Response.json(
          { error: "Free-tier safety cap reached; cache is temporarily read-only." },
          { status: 507 }
        );
      }

      // 3. Read & strictly validate payload
      const body = await request.arrayBuffer();
      const size = body.byteLength;
      if (size === 0) {
        return Response.json({ error: "Empty payload" }, { status: 400 });
      }

      let contentType: string;
      if (type === "covers") {
        if (size > MAX_WEBP_BYTES) {
          return Response.json({ error: "WebP cover exceeds 250 KB limit" }, { status: 413 });
        }
        if (!isWebpMagic(body)) {
          return Response.json({ error: "Invalid WebP binary signature" }, { status: 415 });
        }
        contentType = "image/webp";
      } else {
        if (size > MAX_JSON_BYTES) {
          return Response.json({ error: "JSON metadata exceeds 50 KB limit" }, { status: 413 });
        }
        try {
          const text = new TextDecoder().decode(body);
          const parsedJson = JSON.parse(text);
          if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
            return Response.json({ error: "JSON payload must be an object" }, { status: 400 });
          }
        } catch {
          return Response.json({ error: "Malformed JSON" }, { status: 400 });
        }
        contentType = "application/json; charset=utf-8";
      }

      if (currentBytes + size > maxStorage) {
        return Response.json({ error: "Storage cap would be exceeded" }, { status: 507 });
      }

      // 4. Write-once conditional PUT to R2
      const putResult = await env.CACHE_BUCKET.put(r2Key, body, {
        httpMetadata: { contentType },
        onlyIf: { etagDoesNotMatch: "*" },
      });
      if (!putResult) {
        return Response.json({ error: "Already exists (race condition)" }, { status: 409 });
      }

      // 5. Update D1 accounting counters
      await env.STATS_DB.batch([
        env.STATS_DB.prepare(
          "UPDATE global_stats SET total_bytes = total_bytes + ?, total_objects = total_objects + 1 WHERE id = 1"
        ).bind(size),
        env.STATS_DB.prepare(
          "INSERT INTO monthly_writes (year_month, write_count) VALUES (?, 1) ON CONFLICT(year_month) DO UPDATE SET write_count = write_count + 1"
        ).bind(ym),
      ]);

      return Response.json({ ok: true, key: r2Key, bytes: size }, { status: 201 });
    }

  return Response.json({ error: "Method not allowed" }, { status: 405 });
}

const HARD_PENALTY_KW = ["karaoke", "karaoké", "tribute", "cover", "parody", "reaction", "tutorial"];
const SOFT_PENALTY_KW = ["live", "concert", "remix", "slowed", "sped up", "nightcore", "8d", "acoustic", "instrumental"];

function tokenSimilarity(a: string, b: string): number {
  const norm = (s: string) =>
    s
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const na = norm(a);
  const nb = norm(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const sa = new Set(na.split(" "));
  const sb = new Set(nb.split(" "));
  let inter = 0;
  for (const w of sa) if (sb.has(w)) inter++;
  return (2 * inter) / (sa.size + sb.size);
}

async function searchYouTubeMusic(
  song: string,
  artist: string,
  album: string
): Promise<{ video_id: string; title: string; artist: string; url: string; score: number } | null> {
  const cleanAlbum = album && album.toLowerCase() !== "single / inconnu" ? album : "";
  const query = [artist, song, cleanAlbum].filter(Boolean).join(" ").trim();
  try {
    const resp = await fetch("https://music.youtube.com/youtubei/v1/search?prettyPrint=false", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36",
        "Origin": "https://music.youtube.com",
        "Referer": "https://music.youtube.com/",
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: "WEB_REMIX",
            clientVersion: "1.20240501.01.00",
            hl: "en",
            gl: "US",
          },
        },
        query,
        params: "EgWKAQIIAWoMEAMQBBAJEAoQBRAV", // filter="songs"
      }),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as any;
    const candidates: Array<{ videoId: string; title: string; subtitle: string }> = [];

    const walk = (node: any): void => {
      if (!node || typeof node !== "object") return;
      if (node.musicResponsiveListItemRenderer) {
        const r = node.musicResponsiveListItemRenderer;
        const vid =
          r.playlistItemData?.videoId ||
          r.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
            ?.playNavigationEndpoint?.watchEndpoint?.videoId;
        if (typeof vid === "string" && /^[a-zA-Z0-9_-]{11}$/.test(vid)) {
          const cols = r.flexColumns || [];
          const title =
            cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs
              ?.map((x: any) => x.text)
              .join("") || "";
          const subtitle =
            cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs
              ?.map((x: any) => x.text)
              .join("") || "";
          candidates.push({ videoId: vid, title, subtitle });
        }
      }
      if (Array.isArray(node)) {
        for (const item of node) walk(item);
      } else {
        for (const val of Object.values(node)) walk(val);
      }
    };
    walk(data);

    if (candidates.length === 0) return null;
    const reqCtx = `${song} ${cleanAlbum}`.toLowerCase();
    let best: { video_id: string; title: string; artist: string; url: string; score: number } | null = null;
    for (const c of candidates.slice(0, 10)) {
      let score =
        tokenSimilarity(song, c.title) * 0.65 + tokenSimilarity(artist, c.subtitle) * 0.35;
      const candText = `${c.title} ${c.subtitle}`.toLowerCase();
      for (const kw of HARD_PENALTY_KW) {
        if (candText.includes(kw) && !reqCtx.includes(kw)) score -= 0.45;
      }
      for (const kw of SOFT_PENALTY_KW) {
        if (candText.includes(kw) && !reqCtx.includes(kw)) score -= 0.3;
      }
      if (!best || score > best.score) {
        best = {
          video_id: c.videoId,
          title: c.title || song,
          artist: c.subtitle || artist,
          url: `https://music.youtube.com/watch?v=${c.videoId}`,
          score: Math.round(score * 1000) / 1000,
        };
      }
    }
    return best;
  } catch {
    return null;
  }
}


