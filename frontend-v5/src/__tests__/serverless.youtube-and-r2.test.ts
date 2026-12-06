import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { serverlessDb } from "../serverless/db";
import { browserEnrichment } from "../serverless/enrichment";
import { handleServerlessApi } from "../serverless/router";
import { BrowserSharedCacheClient, sharedCacheClient } from "../serverless/sharedCache";

describe("Serverless Full-Track YouTube Music Integration & Cloudflare R2 Shared Cache", () => {
  beforeEach(async () => {
    await serverlessDb.resetAll();
    sharedCacheClient.updateConfig({ enabled: false, worker_url: "", token: "" });
  });

  it("resolves YouTube Music videoId instantaneously from imported YouTube Music Takeout track metadata", async () => {
    const p = serverlessDb.createProfile("YTM");
    serverlessDb.addImportedBatch({
      profileId: p.id,
      provider: "youtube_music",
      filename: "watch-history.json",
      events: [
        {
          source_provider: "youtube_music",
          started_at_local: "2024-08-01T12:00:00",
          date: "2024-08-01",
          month: "2024-08",
          year: 2024,
          hour: 12,
          dow: 3,
          play_duration_ms: 180_000,
          media_duration_ms: 240_000,
          completion_ratio: 0.75,
          end_reason_type: null,
          device_label: null,
          container_type: null,
          playlist_name: null,
          offline: false,
          incognito: false,
          shuffle: false,
          audio_quality: null,
          track_key: "daft punk::get lucky::get lucky",
          song_name: "Get Lucky",
          artist_name: "Daft Punk",
          artist_group_key: "daft punk",
          album_name: "Get Lucky",
          album_group_key: "daft punk::get lucky",
          genre: "Electronic",
          release_year: 2013,
        },
      ],
      tracks: {
        "daft punk::get lucky::get lucky": { youtube_video_id: "5NV6Rdv1a3I" },
      },
    });

    const res = await handleServerlessApi(
      "/api/v4/playback/resolve?song=Get%20Lucky&artist=Daft%20Punk"
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.cached).toBe(true);
    expect(data.provider).toBe("youtube_iframe");
    expect(data.video_id).toBe("5NV6Rdv1a3I");
    expect(data.url).toBe("https://music.youtube.com/watch?v=5NV6Rdv1a3I");
  });

  it("resolves full-track YouTube videoId via Cloudflare Worker /v1/ytmusic/search and caches to R2", async () => {
    const mockFetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const s = String(url);
      if (s.includes("/v1/asset/tracks/") && (!init?.method || init.method === "GET")) {
        return new Response(null, { status: 404 });
      }
      if (s.includes("/v1/ytmusic/search")) {
        return new Response(
          JSON.stringify({
            ok: true,
            video_id: "pFptt7Cargc",
            title: "Let It Happen",
            artist: "Tame Impala",
            url: "https://music.youtube.com/watch?v=pFptt7Cargc",
          }),
          { status: 200 }
        );
      }
      if (s.includes("itunes.apple.com/search")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                trackName: "Let It Happen",
                artistName: "Tame Impala",
                collectionName: "Currents",
                artworkUrl100: "https://is1-ssl.mzstatic.com/image/100x100bb.jpg",
                previewUrl: "https://audio-ssl.itunes.apple.com/preview.m4a",
                trackTimeMillis: 467000,
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (s.includes("/v1/asset/tracks/") && init?.method === "PUT") {
        return new Response(JSON.stringify({ ok: true }), { status: 201 });
      }
      return new Response(null, { status: 404 });
    });

    sharedCacheClient.setNativeFetch(mockFetch as any);
    browserEnrichment.setNativeFetch(mockFetch as any);
    sharedCacheClient.updateConfig({
      enabled: true,
      worker_url: "https://amdatawrap-cache.example.workers.dev",
      token: "circle-token",
    });

    const res = await handleServerlessApi(
      "/api/v4/playback/resolve?song=Let%20It%20Happen&artist=Tame%20Impala&album=Currents"
    );
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.provider).toBe("youtube_iframe");
    expect(data.video_id).toBe("pFptt7Cargc");
    expect(data.artwork_url).toBe("https://is1-ssl.mzstatic.com/image/600x600bb.jpg");

    // Verify Worker /v1/ytmusic/search was called with X-AMDW-Token
    const ytCall = mockFetch.mock.calls.find((c) => String(c[0]).includes("/v1/ytmusic/search"));
    expect(ytCall).toBeTruthy();
    expect((ytCall?.[1]?.headers as any)?.["X-AMDW-Token"]).toBe("circle-token");
  });

  it("falls back to CORS-native MusicBrainz url-rels for full-track YouTube videoId when no Cloudflare Worker is configured", async () => {
    const mockFetch = vi.fn(async (url: RequestInfo | URL) => {
      const s = String(url);
      if (s.includes("musicbrainz.org/ws/2/recording/?query=")) {
        return new Response(JSON.stringify({ recordings: [{ id: "mb-rec-123" }] }), { status: 200 });
      }
      if (s.includes("musicbrainz.org/ws/2/recording/mb-rec-123")) {
        return new Response(
          JSON.stringify({
            relations: [{ url: { resource: "https://www.youtube.com/watch?v=JwYX52BP2Sk" } }],
          }),
          { status: 200 }
        );
      }
      if (s.includes("itunes.apple.com/search")) {
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    browserEnrichment.setNativeFetch(mockFetch as any);
    const res = await handleServerlessApi(
      "/api/v4/playback/resolve?song=Time&artist=Pink%20Floyd"
    );
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.provider).toBe("youtube_iframe");
    expect(data.video_id).toBe("JwYX52BP2Sk");
  });

  it("records real scrobbles via POST /api/v4/playback/scrobble, serves apple-hints and track-bpm", async () => {
    await handleServerlessApi("/api/demo/load", { method: "POST" });
    const before = (await (await handleServerlessApi("/api/analytics/overview")).json()).kpis.plays;

    const scrobbleRes = await handleServerlessApi("/api/v4/playback/scrobble", {
      method: "POST",
      body: JSON.stringify({
        song_name: "Get Lucky",
        artist_name: "Daft Punk",
        album_name: "Random Access Memories",
        play_duration_ms: 369000,
        media_duration_ms: 369000,
        provider: "youtube_iframe",
      }),
    });
    expect(scrobbleRes.status).toBe(200);
    const scrobble = await scrobbleRes.json();
    expect(scrobble.ok).toBe(true);

    const after = (await (await handleServerlessApi("/api/analytics/overview")).json()).kpis.plays;
    expect(after).toBe(before + 1);

    const bpm = await (
      await handleServerlessApi("/api/external/track-bpm?song=Get%20Lucky&artist=Daft%20Punk")
    ).json();
    expect(bpm.found).toBe(true);
    expect(bpm.bpm).toBe(116);

    const hints = await (
      await handleServerlessApi("/api/v4/playback/apple-hints?song=Get%20Lucky&artist=Daft%20Punk")
    ).json();
    expect(hints.ok).toBe(true);
    expect(hints.artist_name).toBe("Daft Punk");
  });

  it("opens Cloudflare R2 circuit breaker after 3 server errors and handles artwork read-through + Worker proxy", async () => {
    const mockFetch = vi.fn();
    const client = new BrowserSharedCacheClient(mockFetch as any);
    client.updateConfig({
      enabled: true,
      worker_url: "https://cache.example.workers.dev",
      token: "tok",
    });

    // Artwork miss in R2 -> Worker /v1/proxy/image hit
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
    mockFetch.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }));
    const artRes = await client.resolveArtworkResponse("https://is1-ssl.mzstatic.com/cover.jpg", 400);
    expect(artRes.status).toBe(200);

    // 3 consecutive 500s open the circuit breaker
    mockFetch.mockResolvedValue(new Response("err", { status: 500 }));
    await client.getJson("tracks", "aa/test.json");
    await client.getJson("tracks", "aa/test.json");
    await client.getJson("tracks", "aa/test.json");
    expect(client.getStatus().circuit_open).toBe(true);
    expect(client.isActive()).toBe(false);
  });
});
