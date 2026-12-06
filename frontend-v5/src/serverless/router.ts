/**
 * Unified Serverless /api/* Router & Browser Transport Interceptor.
 * When standalone mode is active (VITE_STANDALONE=true or ?standalone=1),
 * intercepts fetch("/api/...") and EventSource("/api/enrichment/stream")
 * and routes them to the 100% browser-local engine (IndexedDB + fflate + Cloudflare R2).
 */

import {
  computeAtlas,
  computeBehavior,
  computeCamelot,
  computeCapabilities,
  computeChrono,
  computeCompass,
  computeDetailAlbum,
  computeDetailArtist,
  computeDetailDay,
  computeEras,
  computeFilters,
  computeGalaxy,
  computeHistory,
  computeIceberg,
  computeOverview,
  computePersona,
  computeScience,
  computeSearch,
  computeSessions,
  computeTops,
  computeVinylCrate,
  computeVinylDetail,
  computeWrapped,
  exportHistoryCsv,
} from "./analytics";
import { serverlessDb } from "./db";
import { browserEnrichment } from "./enrichment";
import { IMPORT_GUIDES, parseImportedFile, previewImportedFile } from "./importers";
import { sharedCacheClient } from "./sharedCache";

let workerSeq = 0;
async function runInImportWorker<T>(op: "parse" | "preview", file: File, providerHint?: string): Promise<T> {
  if (typeof Worker === "undefined") {
    return (op === "preview" ? previewImportedFile(file) : parseImportedFile(file, providerHint)) as Promise<T>;
  }
  return new Promise<T>((resolve, reject) => {
    const worker = new Worker(new URL("./importWorker.ts", import.meta.url), { type: "module" });
    const id = ++workerSeq;
    worker.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; result?: T; error?: string }>) => {
      worker.terminate();
      if (ev.data.ok) resolve(ev.data.result as T);
      else reject(new Error(ev.data.error || "Import worker error"));
    };
    worker.onerror = (err) => {
      worker.terminate();
      reject(new Error(err.message || "Import worker crashed"));
    };
    worker.postMessage({ id, op, file, providerHint });
  });
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

async function readJsonBody(init?: RequestInit): Promise<any> {
  if (!init?.body) return {};
  if (typeof init.body === "string") {
    try {
      return JSON.parse(init.body);
    } catch {
      return {};
    }
  }
  return {};
}

function buildProfileList() {
  return serverlessDb.profiles.map((p) => {
    const pids = new Set(serverlessDb.resolveProfileIds(p.id));
    const evs = serverlessDb.events.filter((e) => pids.has(e.profile_id));
    const sources = serverlessDb.sources.filter((s) => s.profile_id === p.id);
    return {
      ...p,
      total_plays: evs.length,
      events_count: evs.length,
      unique_tracks: new Set(evs.map((e) => e.track_key)).size,
      platforms: Array.from(new Set(evs.map((e) => e.source_provider))),
      sources,
    };
  });
}

export async function handleServerlessApi(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  await serverlessDb.ensureLoaded();

  const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const method = (init?.method || (typeof input !== "string" && !(input instanceof URL) ? input.method : "GET") || "GET").toUpperCase();
  const parsed = new URL(rawUrl, "http://localhost");
  const path = parsed.pathname;
  const qs = parsed.searchParams;

  // --- System & Health ---
  if (path === "/api/health" && method === "GET") {
    const active = serverlessDb.getActiveProfile();
    const hasData = serverlessDb.events.length > 0;
    return jsonResponse({
      status: "ok",
      version: "4.1.0-serverless",
      mode: "serverless",
      has_data: hasData,
      meta: active ? { profile: active.name, events: serverlessDb.events.length } : null,
      enrichment: browserEnrichment.getSnapshot(),
      parquet_snapshot: {
        exists: hasData,
        path: "indexeddb://amdatawrap_v4_serverless",
        rows: serverlessDb.events.length,
        exported_at: null,
        size_bytes: 0,
      },
      jobs: { running: false, pending: 0, completed: 0, failed: 0 },
    });
  }

  if (path === "/api/v3/jobs/status" && method === "GET") {
    return jsonResponse({
      jobs: { running: false, pending: 0, completed: 0, failed: 0, current_target: null },
      parquet: {
        exists: serverlessDb.events.length > 0,
        rows: serverlessDb.events.length,
        exported_at: null,
        size_bytes: 0,
      },
    });
  }

  if (path === "/api/version" && method === "GET") {
    return jsonResponse({
      current_version: "4.1.0-serverless",
      latest_version: null,
      update_available: false,
      release_url: "https://github.com/Pibaps/AMDataWrap/releases",
    });
  }

  if (path === "/api/shared-cache/config") {
    if (method === "GET") {
      return jsonResponse(sharedCacheClient.getStatus());
    }
    if (method === "PUT" || method === "POST") {
      const body = await readJsonBody(init);
      const status = sharedCacheClient.updateConfig({
        enabled: body.enabled,
        worker_url: body.worker_url,
        ...(body.token !== undefined ? { token: body.token } : {}),
      });
      browserEnrichment.notifyConfigChanged();
      return jsonResponse(status);
    }
  }

  if (path === "/api/artwork-proxy" && method === "GET") {
    const target = qs.get("url") || "";
    const w = Number(qs.get("w") || 400);
    if (!target) return jsonResponse({ error: "Missing url" }, 400);
    return sharedCacheClient.resolveArtworkResponse(target, w);
  }

  // --- Demo Dataset ---
  if ((path === "/api/demo/load" || path === "/api/v4/demo/load") && method === "POST") {
    const profile = serverlessDb.loadDemoDataset();
    await serverlessDb.persistNow();
    return jsonResponse({ ok: true, profile_id: profile.id, events: serverlessDb.events.length });
  }
  if ((path === "/api/demo/unload" || path === "/api/v4/demo/unload") && method === "POST") {
    const demoProfiles = serverlessDb.profiles.filter(
      (p) => p.name === "Démo Vinyle" || p.name === "Démo — Salon d'écoute"
    );
    for (const dp of demoProfiles) {
      serverlessDb.deleteProfile(dp.id);
    }
    await serverlessDb.persistNow();
    return jsonResponse({ ok: true, unloaded: demoProfiles.length });
  }

  // --- Filters & Capabilities ---
  if (path === "/api/filters" && method === "GET") {
    return jsonResponse(computeFilters(qs));
  }
  if (path === "/api/v4/profile/capabilities" && method === "GET") {
    return jsonResponse(computeCapabilities(qs));
  }

  // --- Profiles ---
  if (path === "/api/v4/profiles" && method === "GET") {
    return jsonResponse({ profiles: buildProfileList() });
  }
  if (path === "/api/v4/profiles" && method === "POST") {
    const body = await readJsonBody(init);
    const p = serverlessDb.createProfile(body.name || "Nouveau profil", body.kind || "standard", body.merged_profile_ids || []);
    await serverlessDb.persistNow();
    return jsonResponse({ profile: p, profiles: buildProfileList() }, 201);
  }

  const profileExportMatch = path.match(/^\/api\/v4\/profiles\/(\d+)\/export$/);
  if (profileExportMatch && method === "GET") {
    const backup = serverlessDb.exportProfileBackup(Number(profileExportMatch[1]));
    if (!backup) return jsonResponse({ error: "Not found" }, 404);
    return new Response(JSON.stringify(backup, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="amdatawrap-profile-${profileExportMatch[1]}.json"`,
      },
    });
  }

  if (path === "/api/v4/profiles/import-backup" && method === "POST") {
    const fd = init?.body instanceof FormData ? init.body : null;
    const file = fd?.get("file");
    if (!(file instanceof File)) return jsonResponse({ error: "Missing file" }, 400);
    const parsedBackup = await runInImportWorker<Awaited<ReturnType<typeof parseImportedFile>>>("parse", file, "backup");
    const p = serverlessDb.createProfile(file.name.replace(/\.json$/i, "") || "Backup");
    serverlessDb.activateProfile(p.id);
    const { inserted, skipped_duplicates } = serverlessDb.addImportedBatch({
      profileId: p.id,
      provider: "backup",
      filename: file.name,
      events: parsedBackup.events,
      tracks: parsedBackup.tracks,
      lyricEvents: parsedBackup.lyricEvents,
    });
    await serverlessDb.persistNow();
    return jsonResponse({ ok: true, profile: p, inserted, inserted_events: inserted, skipped_duplicates });
  }

  const profileActivateMatch = path.match(/^\/api\/v4\/profiles\/(\d+)\/activate$/);
  if (profileActivateMatch && method === "POST") {
    const p = serverlessDb.activateProfile(Number(profileActivateMatch[1]));
    if (!p) return jsonResponse({ error: "Not found" }, 404);
    await serverlessDb.persistNow();
    return jsonResponse({ ok: true, profile: p, profiles: buildProfileList() });
  }

  const sourceDelMatch = path.match(/^\/api\/v4\/profiles\/(\d+)\/sources\/(\d+)$/);
  if (sourceDelMatch && method === "DELETE") {
    const ok = serverlessDb.deleteSource(Number(sourceDelMatch[1]), Number(sourceDelMatch[2]));
    if (ok) await serverlessDb.persistNow();
    return jsonResponse({ ok, profiles: buildProfileList() }, ok ? 200 : 404);
  }

  const profileIdMatch = path.match(/^\/api\/v4\/profiles\/(\d+)$/);
  if (profileIdMatch) {
    const pid = Number(profileIdMatch[1]);
    if (method === "DELETE") {
      const ok = serverlessDb.deleteProfile(pid);
      if (ok) await serverlessDb.persistNow();
      return jsonResponse({ ok, profiles: buildProfileList() }, ok ? 200 : 404);
    }
    if (method === "PATCH" || method === "PUT") {
      const body = await readJsonBody(init);
      const p = serverlessDb.renameProfile(pid, body.name || "");
      if (p) await serverlessDb.persistNow();
      return jsonResponse({ ok: Boolean(p), profile: p, profiles: buildProfileList() });
    }
  }

  // --- Imports ---
  if (path === "/api/v4/import/guides" && method === "GET") {
    return jsonResponse(IMPORT_GUIDES);
  }
  if (path === "/api/v4/import/preview" && method === "POST") {
    const fd = init?.body instanceof FormData ? init.body : null;
    const file = fd?.get("file");
    if (!(file instanceof File)) return jsonResponse({ error: "Missing file" }, 400);
    return jsonResponse(await runInImportWorker("preview", file));
  }
  if (path === "/api/v4/import" && method === "POST") {
    const fd = init?.body instanceof FormData ? init.body : null;
    const file = fd?.get("file");
    if (!(file instanceof File)) return jsonResponse({ error: "Missing file" }, 400);
    const providerHint = String(fd?.get("provider") || "auto");
    const profileName = String(fd?.get("profile_name") || "").trim();
    const profileIdRaw = fd?.get("profile_id");

    const parsedImport = await runInImportWorker<Awaited<ReturnType<typeof parseImportedFile>>>("parse", file, providerHint);
    const isDemoProfile = (p: { name: string } | null | undefined) =>
      Boolean(p && (p.name === "Démo Vinyle" || p.name === "Démo — Salon d'écoute"));

    // Auto-unload synthetic demo profiles whenever the user imports real data
    const demoProfiles = serverlessDb.profiles.filter((p) => isDemoProfile(p));
    for (const dp of demoProfiles) {
      serverlessDb.deleteProfile(dp.id);
    }

    let profile = profileIdRaw
      ? serverlessDb.profiles.find((p) => p.id === Number(profileIdRaw)) || null
      : null;
    if (isDemoProfile(profile)) {
      profile = null;
    }
    if (!profile) {
      profile = serverlessDb.getActiveProfile();
      if (isDemoProfile(profile)) profile = null;
    }
    if (!profile) {
      profile = serverlessDb.createProfile(profileName || "Profil Principal");
      serverlessDb.activateProfile(profile.id);
    }

    const { source, inserted, skipped_duplicates } = serverlessDb.addImportedBatch({
      profileId: profile.id,
      provider: parsedImport.provider,
      filename: file.name,
      events: parsedImport.events,
      tracks: parsedImport.tracks,
      lyricEvents: parsedImport.lyricEvents,
    });
    await serverlessDb.persistNow();
    if (inserted > 0) {
      browserEnrichment.start();
    }

    const platformLabels: Record<string, string> = {
      apple_music: "Apple Music",
      spotify: "Spotify",
      deezer: "Deezer",
      youtube_music: "YouTube Music",
      tidal: "Tidal",
      backup: "Sauvegarde AMDataWrap",
    };
    const detected_platform = platformLabels[parsedImport.provider] || parsedImport.provider;

    return jsonResponse({
      ok: true,
      job_id: `local-${source.id}`,
      status: "completed",
      profile_id: profile.id,
      provider: parsedImport.provider,
      detected_platform,
      inserted,
      inserted_events: inserted,
      skipped_duplicates,
      events_count: inserted,
    });
  }
  if (path.startsWith("/api/v4/import/progress/") && method === "GET") {
    return jsonResponse({ status: "completed", progress: 100, message: "Import terminé" });
  }
  if (path === "/api/v4/tracking/setup" && method === "GET") {
    return jsonResponse({
      extension_connected: false,
      mode: "serverless",
      instructions: "En mode 100 % navigateur sans backend, importez vos archives directement dans l'onglet Hub.",
    });
  }

  // --- Analytics ---
  if (path === "/api/analytics/overview") return jsonResponse(computeOverview(qs));
  if (path === "/api/analytics/tops/artists") return jsonResponse(computeTops("artists", qs));
  if (path === "/api/analytics/tops/albums") return jsonResponse(computeTops("albums", qs));
  if (path === "/api/analytics/tops/tracks") return jsonResponse(computeTops("tracks", qs));
  if (path === "/api/analytics/tops/genres") return jsonResponse(computeTops("genres", qs));
  if (path === "/api/analytics/chronobiology") return jsonResponse(computeChrono(qs));
  if (path === "/api/analytics/persona") return jsonResponse(computePersona(qs));
  if (path === "/api/analytics/behavior") return jsonResponse(computeBehavior(qs));
  if (path === "/api/analytics/wrapped") return jsonResponse(computeWrapped(qs));
  if (path === "/api/analytics/galaxy") return jsonResponse(computeGalaxy(qs));
  if (path === "/api/v3/analytics/science") return jsonResponse(computeScience(qs));
  if (path === "/api/v3/analytics/eras") return jsonResponse(computeEras(qs));
  if (path === "/api/v3/analytics/camelot") return jsonResponse(computeCamelot(qs));
  if (path === "/api/v3/analytics/atlas") return jsonResponse(computeAtlas(qs));
  if (path === "/api/v3/analytics/atlas/enrich" && method === "POST") {
    const resolved = await browserEnrichment.enrichTopArtistsGeo(25);
    return jsonResponse({ ok: true, resolved, atlas: computeAtlas(qs) });
  }
  if (path === "/api/v3/analytics/compass") return jsonResponse(computeCompass(qs));
  if (path === "/api/v3/analytics/iceberg") return jsonResponse(computeIceberg(qs));
  if (path === "/api/v3/search") return jsonResponse(computeSearch(qs));
  if (path === "/api/v3/search/suggest") {
    const res = computeSearch(qs);
    const artistSugs = (res.artists || []).slice(0, 3).map((a) => ({
      kind: "artist" as const,
      label: a.artist_name,
      sublabel: `${a.track_count ?? 0} titres`,
      query: a.artist_name,
      artwork_url: a.artwork_url ?? null,
      plays: a.plays ?? 0,
    }));
    const albumSugs = (res.albums || []).slice(0, 2).map((alb) => ({
      kind: "album" as const,
      label: alb.album_name,
      sublabel: alb.artist_name,
      query: alb.album_name,
      artwork_url: alb.artwork_url ?? null,
      plays: alb.plays ?? 0,
    }));
    const trackSugs = (res.tracks || []).slice(0, 5).map((t) => ({
      kind: "track" as const,
      label: t.song_name,
      sublabel: `${t.artist_name}${t.album_name ? ` · ${t.album_name}` : ""}`,
      query: t.song_name,
      artwork_url: t.artwork_url ?? null,
      plays: t.plays ?? 0,
    }));
    return jsonResponse({ suggestions: [...artistSugs, ...albumSugs, ...trackSugs].slice(0, 8) });
  }
  if (path === "/api/sessions") return jsonResponse(computeSessions(qs));
  if (path === "/api/history") return jsonResponse(computeHistory(qs));
  if (path === "/api/history/export.csv") {
    return new Response(exportHistoryCsv(qs), {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="amdatawrap-history.csv"',
      },
    });
  }

  // --- Details ---
  const artistDetailMatch = path.match(/^\/api\/detail\/artist\/(.+)$/);
  if (artistDetailMatch) return jsonResponse(computeDetailArtist(decodeURIComponent(artistDetailMatch[1]), qs));
  const albumDetailMatch = path.match(/^\/api\/detail\/album\/(.+)$/);
  if (albumDetailMatch) return jsonResponse(computeDetailAlbum(decodeURIComponent(albumDetailMatch[1]), qs));
  const dayDetailMatch = path.match(/^\/api\/detail\/day\/(.+)$/);
  if (dayDetailMatch) return jsonResponse(computeDetailDay(decodeURIComponent(dayDetailMatch[1]), qs));

  // --- Vinyl Studio ---
  if (path === "/api/v4/vinyl/crate") return jsonResponse(computeVinylCrate(qs));
  const vinylEnrichMatch = path.match(/^\/api\/v4\/vinyl\/(.+)\/enrich$/);
  if (vinylEnrichMatch && method === "POST") {
    const albumKey = decodeURIComponent(vinylEnrichMatch[1]);
    const detail = computeDetailAlbum(albumKey, qs);
    await browserEnrichment.enrichVinylPressing(
      albumKey,
      detail.summary.album_name || albumKey,
      detail.summary.artist_name || ""
    );
    const tracks = Object.values(serverlessDb.tracks).filter((t) => t.album_group_key === albumKey);
    for (const t of tracks.slice(0, 6)) {
      await browserEnrichment.enrichSingleTrack(t);
    }
    serverlessDb.schedulePersist();
    return jsonResponse(computeVinylDetail(albumKey, qs));
  }
  const vinylDetailMatch = path.match(/^\/api\/v4\/vinyl\/(.+)$/);
  if (vinylDetailMatch) return jsonResponse(computeVinylDetail(decodeURIComponent(vinylDetailMatch[1]), qs));

  // --- Playback & External ---
  if (path === "/api/v4/playback/resolve") {
    const body = method === "POST" ? await readJsonBody(init) : {};
    const artist = String(body.artist || qs.get("artist") || "");
    const title = String(body.title || body.song || qs.get("title") || qs.get("song") || "");
    const album = String(body.album || qs.get("album") || "");
    const trackKey = body.track_key || qs.get("track_key") || undefined;
    const forceRefresh = body.force_refresh === true || qs.get("force_refresh") === "true";
    return jsonResponse(
      await browserEnrichment.resolvePlayback({
        artist,
        title,
        album,
        track_key: trackKey,
        force_refresh: forceRefresh,
      })
    );
  }
  if (path === "/api/v4/playback/apple-hints") {
    const song = qs.get("song") || "";
    const artist = qs.get("artist") || "";
    const tk = qs.get("track_key") || "";
    const existing =
      (tk ? serverlessDb.tracks[tk] : undefined) ||
      Object.values(serverlessDb.tracks).find(
        (t) =>
          t.song_name.toLowerCase() === song.toLowerCase() &&
          (!artist || t.artist_name.toLowerCase() === artist.toLowerCase())
      );
    return jsonResponse({
      ok: Boolean(existing),
      track_key: existing?.track_key || tk,
      album_key: existing?.album_group_key ?? null,
      apple_song_id: existing?.apple_song_id ?? null,
      isrcs: existing?.isrc ? [existing.isrc] : [],
      artist_name: existing?.artist_name || artist,
      album_name: existing?.album_name || "",
    });
  }
  if (path === "/api/v4/playback/scrobble" && method === "POST") {
    const body = await readJsonBody(init);
    const ev = serverlessDb.recordScrobble({
      song_name: String(body.song_name || body.title || ""),
      artist_name: String(body.artist_name || body.artist || ""),
      album_name: String(body.album_name || body.album || ""),
      play_duration_ms: Number(body.play_duration_ms || body.played_ms || 180_000),
      media_duration_ms: Number(body.media_duration_ms || body.duration_ms || 180_000),
      provider: String(body.provider || body.source_provider || "youtube_iframe"),
    });
    return jsonResponse({ ok: Boolean(ev), event_id: ev?.id ?? null });
  }
  if (path === "/api/external/lyrics") {
    const artist = qs.get("artist") || "";
    const title = qs.get("title") || qs.get("song") || "";
    const album = qs.get("album") || "";
    return jsonResponse(await browserEnrichment.fetchLyrics(artist, title, album));
  }
  if (path === "/api/external/track-bpm") {
    const artist = qs.get("artist") || "";
    const song = qs.get("song") || qs.get("title") || "";
    return jsonResponse(browserEnrichment.lookupTrackBpm(artist, song));
  }

  // --- Enrichment ---
  if (path === "/api/enrichment/status") return jsonResponse(browserEnrichment.getSnapshot());
  if (path === "/api/enrichment/start" && method === "POST") return jsonResponse(browserEnrichment.start());
  if (path === "/api/enrichment/stop" && method === "POST") return jsonResponse(browserEnrichment.stop());
  if (path === "/api/v4/enrichment/repair" && method === "POST") {
    const queued = browserEnrichment.repairMissing();
    if (queued > 0) browserEnrichment.start();
    return jsonResponse({ ok: true, queued_tracks: queued });
  }

  return jsonResponse({ error: `Unknown serverless route: ${method} ${path}` }, 404);
}

let installed = false;

/**
 * Installs the browser-local fetch + EventSource interceptor for `/api/*` requests.
 * All external URLs (iTunes, LRCLIB, Cloudflare R2 Worker, etc.) pass straight through
 * to the native `fetch`.
 */
export function installServerlessTransport(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;

  const nativeFetch = window.fetch.bind(window);
  sharedCacheClient.setNativeFetch(nativeFetch);
  browserEnrichment.setNativeFetch(nativeFetch);

  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.startsWith("/api/")) {
      return handleServerlessApi(input, init);
    }
    return nativeFetch(input, init);
  };

  // Virtual EventSource for /api/enrichment/stream
  const NativeEventSource = window.EventSource;
  class ServerlessEventSource {
    onmessage: ((ev: MessageEvent) => void) | null = null;
    onerror: ((ev: Event) => void) | null = null;
    readyState = 1;
    private unsub: (() => void) | null = null;

    constructor(url: string | URL) {
      const s = String(url);
      if (!s.startsWith("/api/enrichment/stream")) {
        if (NativeEventSource) {
          return new NativeEventSource(url) as any;
        }
        return;
      }
      this.unsub = browserEnrichment.subscribe((snap) => {
        if (this.onmessage) {
          this.onmessage(new MessageEvent("message", { data: JSON.stringify(snap) }));
        }
      });
      // Emit initial snapshot asynchronously
      setTimeout(() => {
        if (this.onmessage) {
          this.onmessage(
            new MessageEvent("message", { data: JSON.stringify(browserEnrichment.getSnapshot()) })
          );
        }
      }, 20);
    }

    close(): void {
      this.readyState = 2;
      this.unsub?.();
      this.unsub = null;
    }
  }

  (window as any).EventSource = ServerlessEventSource;

  // Virtual XMLHttpRequest for /api/* uploads (used by HubPage.tsx for POST /api/v4/import)
  const NativeXHR = window.XMLHttpRequest;
  class ServerlessXMLHttpRequest {
    readyState = 0;
    status = 0;
    statusText = "";
    responseText = "";
    response: any = "";
    onload: ((ev: ProgressEvent) => void) | null = null;
    onerror: ((ev: ProgressEvent) => void) | null = null;
    onreadystatechange: (() => void) | null = null;
    upload: {
      onprogress: ((ev: ProgressEvent) => void) | null;
      onload: ((ev: ProgressEvent) => void) | null;
    } = { onprogress: null, onload: null };

    private method = "GET";
    private url = "";
    private headers: Record<string, string> = {};
    private nativeXhr: XMLHttpRequest | null = null;

    open(method: string, url: string | URL, async = true): void {
      this.method = method.toUpperCase();
      this.url = String(url);
      this.readyState = 1;
      if (!this.url.startsWith("/api/") && NativeXHR) {
        this.nativeXhr = new NativeXHR();
        this.nativeXhr.open(method, this.url, async);
      }
    }

    setRequestHeader(name: string, value: string): void {
      this.headers[name] = value;
      this.nativeXhr?.setRequestHeader(name, value);
    }

    abort(): void {
      this.nativeXhr?.abort();
    }

    send(body?: Document | XMLHttpRequestBodyInit | null): void {
      if (this.nativeXhr) {
        this.nativeXhr.onload = (ev) => {
          this.status = this.nativeXhr!.status;
          this.statusText = this.nativeXhr!.statusText;
          this.responseText = this.nativeXhr!.responseText;
          this.response = this.nativeXhr!.response;
          this.readyState = 4;
          this.onload?.(ev);
        };
        this.nativeXhr.onerror = (ev) => this.onerror?.(ev);
        this.nativeXhr.send(body);
        return;
      }

      // Route /api/* directly to the in-browser serverless engine
      try {
        this.upload.onprogress?.(
          new ProgressEvent("progress", { lengthComputable: true, loaded: 100, total: 100 })
        );
        this.upload.onload?.(new ProgressEvent("load"));
      } catch {
        // ignore synthetic event errors in older environments
      }

      void handleServerlessApi(this.url, {
        method: this.method,
        headers: Object.keys(this.headers).length > 0 ? this.headers : undefined,
        body: (body as BodyInit) ?? undefined,
      })
        .then(async (res) => {
          this.status = res.status;
          this.statusText = res.statusText || (res.ok ? "OK" : "Error");
          this.responseText = await res.text();
          this.response = this.responseText;
          this.readyState = 4;
          this.onreadystatechange?.();
          this.onload?.(new ProgressEvent("load"));
        })
        .catch(() => {
          this.status = 0;
          this.readyState = 4;
          this.onerror?.(new ProgressEvent("error"));
        });
    }
  }

  (window as any).XMLHttpRequest = ServerlessXMLHttpRequest;

  // Silence local backend WebSocket attempts (/ws/now-playing, /ws/bridge) in standalone mode
  const NativeWS = window.WebSocket;
  class ServerlessWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 3;
    onopen: ((ev: Event) => void) | null = null;
    onmessage: ((ev: MessageEvent) => void) | null = null;
    onerror: ((ev: Event) => void) | null = null;
    onclose: ((ev: CloseEvent) => void) | null = null;

    constructor(url: string | URL, protocols?: string | string[]) {
      const s = String(url);
      if (!s.includes("/ws/")) {
        return new NativeWS(url, protocols) as any;
      }
      // Stay cleanly closed without triggering network errors in console
    }
    send(): void {}
    close(): void {}
    addEventListener(): void {}
    removeEventListener(): void {}
  }
  (window as any).WebSocket = ServerlessWebSocket;
}

