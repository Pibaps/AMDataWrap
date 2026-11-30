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
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return Response.json({ status: "ok", service: "amdatawrap-cache" });
    }

    if (!checkToken(request, env)) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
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
  },
};
