import "fake-indexeddb/auto";
import { zipSync, strToU8 } from "fflate";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { serverlessDb } from "../serverless/db";
import { parseImportedFile, previewImportedFile } from "../serverless/importers";
import { handleServerlessApi } from "../serverless/router";
import { BrowserSharedCacheClient } from "../serverless/sharedCache";

describe("Serverless 100% Browser-Only Engine", () => {
  beforeEach(async () => {
    await serverlessDb.resetAll();
  });

  it("loads demo dataset and serves all analytics endpoints with valid schemas", async () => {
    const demoRes = await handleServerlessApi("/api/demo/load", { method: "POST" });
    expect(demoRes.status).toBe(200);
    const demoJson = await demoRes.json();
    expect(demoJson.ok).toBe(true);
    expect(demoJson.events).toBeGreaterThan(500);

    const endpoints = [
      "/api/health",
      "/api/filters",
      "/api/v4/profile/capabilities",
      "/api/analytics/overview",
      "/api/analytics/tops/artists",
      "/api/analytics/tops/albums",
      "/api/analytics/tops/tracks",
      "/api/analytics/tops/genres",
      "/api/analytics/chronobiology",
      "/api/analytics/persona",
      "/api/analytics/behavior",
      "/api/analytics/wrapped",
      "/api/analytics/galaxy",
      "/api/v3/analytics/science",
      "/api/v3/analytics/eras",
      "/api/v3/analytics/camelot",
      "/api/v3/analytics/atlas",
      "/api/v3/search?q=daft",
      "/api/sessions",
      "/api/history?limit=10",
      "/api/v4/vinyl/crate",
      "/api/v4/profiles",
    ];

    for (const ep of endpoints) {
      const res = await handleServerlessApi(ep);
      expect(res.status, `GET ${ep}`).toBe(200);
      const data = await res.json();
      expect(data, `JSON ${ep}`).toBeTruthy();
    }

    const overview = await (await handleServerlessApi("/api/analytics/overview")).json();
    expect(overview.kpis.plays).toBeGreaterThan(500);
    expect(overview.top_artists.length).toBeGreaterThan(0);

    const crate = await (await handleServerlessApi("/api/v4/vinyl/crate")).json();
    expect(crate.items.length).toBeGreaterThan(0);
    const firstKey = crate.items[0].album_key;
    const vinylRes = await handleServerlessApi(`/api/v4/vinyl/${encodeURIComponent(firstKey)}`);
    expect(vinylRes.status).toBe(200);
    const vinyl = await vinylRes.json();
    expect(vinyl.sides.length).toBeGreaterThan(0);

    const csvRes = await handleServerlessApi("/api/history/export.csv");
    expect(csvRes.status).toBe(200);
    const csvText = await csvRes.text();
    expect(csvText).toContain("started_at_local,song_name,artist_name");
  });

  it("imports Apple Music CSV inside a ZIP archive completely client-side", async () => {
    const csv = [
      "Song Name,Artist Name,Album Name,Event Start Timestamp,Play Duration Milliseconds,Media Duration In Milliseconds,Genre,Device Type,Event Type,Media Type",
      "Get Lucky,Daft Punk,Random Access Memories,2024-05-01T18:30:00Z,369000,369000,Electronic,iPhone,PLAY_END,AUDIO",
      "Instant Crush,Daft Punk,Random Access Memories,2024-05-01T18:37:00Z,337000,337000,Electronic,iPhone,PLAY_END,AUDIO",
    ].join("\n");

    const zipped = zipSync({ "Apple Music Play Activity.csv": strToU8(csv) });
    const file = new File([zipped], "Apple Media Services information.zip", { type: "application/zip" });

    const preview = await previewImportedFile(file);
    expect(preview.detected_provider).toBe("apple_music");
    expect(preview.estimated_events).toBe(2);

    const parsed = await parseImportedFile(file);
    expect(parsed.events).toHaveLength(2);
    expect(parsed.events[0].artist_name).toBe("Daft Punk");
  });

  it("imports Spotify Extended Streaming History JSON completely client-side", async () => {
    const payload = JSON.stringify([
      {
        ts: "2024-06-15T21:10:00Z",
        ms_played: 240000,
        master_metadata_track_name: "Money Trees",
        master_metadata_album_artist_name: "Kendrick Lamar",
        master_metadata_album_album_name: "good kid, m.A.A.d city",
        spotify_track_uri: "spotify:track:2HbKqm4o0w5wEeEFXm2sD4",
        reason_end: "trackdone",
        platform: "iOS",
      },
    ]);
    const file = new File([payload], "Streaming_History_Audio_2024.json", { type: "application/json" });
    const parsed = await parseImportedFile(file);
    expect(parsed.provider).toBe("spotify");
    expect(parsed.events).toHaveLength(1);
    expect(parsed.events[0].song_name).toBe("Money Trees");
  });

  it("supports Cloudflare R2 Shared Cache read-through, populate-on-miss, and 507 read-only guard", async () => {
    const mockFetch = vi.fn();
    const client = new BrowserSharedCacheClient(mockFetch as any);
    client.updateConfig({
      enabled: true,
      worker_url: "https://amdatawrap-cache.example.workers.dev",
      token: "secret-token",
    });

    const key = await client.trackAssetKey("Daft Punk", "Get Lucky");
    expect(key).toMatch(/^[a-f0-9]{2}\/[a-f0-9]{32}\.json$/);

    // 1. Read-through hit
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ artwork_url: "https://is1-ssl.mzstatic.com/cover.jpg" }), { status: 200 })
    );
    const hit = await client.getJson("tracks", key);
    expect(hit).toEqual({ artwork_url: "https://is1-ssl.mzstatic.com/cover.jpg" });
    expect(mockFetch).toHaveBeenCalledWith(
      `https://amdatawrap-cache.example.workers.dev/v1/asset/tracks/${key}`,
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({ "X-AMDW-Token": "secret-token" }),
      })
    );

    // 2. Populate-on-miss PUT -> 201 Created
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 201 }));
    const putOk = await client.putJson("tracks", key, { artwork_url: "https://is1-ssl.mzstatic.com/cover.jpg" });
    expect(putOk).toBe(true);

    // 3. HTTP 507 triggers read-only safety cap
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: "cap" }), { status: 507 }));
    const putCap = await client.putJson("tracks", key, { artwork_url: "https://is1-ssl.mzstatic.com/cover.jpg" });
    expect(putCap).toBe(false);
    expect(client.getStatus().read_only).toBe(true);
  });
});
