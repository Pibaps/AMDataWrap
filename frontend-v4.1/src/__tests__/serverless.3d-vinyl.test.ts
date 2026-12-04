import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { artworkFetchUrl } from "../api/client";
import {
  GROOVE_INNER_R,
  GROOVE_OUTER_R,
  radiusForSideTime,
  sideTimeForRadius,
} from "../scene/textures";
import { serverlessDb } from "../serverless/db";
import { browserEnrichment } from "../serverless/enrichment";
import { handleServerlessApi } from "../serverless/router";
import { sharedCacheClient } from "../serverless/sharedCache";

describe("Serverless 3D Vinyl Studio, Pressing Enrichment & Groove Geometry", () => {
  beforeEach(async () => {
    await serverlessDb.resetAll();
    sharedCacheClient.updateConfig({ enabled: false, worker_url: "", token: "" });
    await handleServerlessApi("/api/demo/load", { method: "POST" });
  });

  it("serves 3D vinyl crate and album detail with Side A / Side B tracklists and pressing metadata", async () => {
    const crateRes = await handleServerlessApi("/api/v4/vinyl/crate?limit=20");
    expect(crateRes.status).toBe(200);
    const crate = await crateRes.json();
    expect(crate.albums.length).toBeGreaterThanOrEqual(5);
    expect(crate.items.length).toBeGreaterThanOrEqual(5);

    const first = crate.items[0];
    expect(first.album_key).toBeTruthy();
    expect(first.vinyl_color_hex).toMatch(/^#[0-9a-f]{6}$/i);

    const detailRes = await handleServerlessApi(
      `/api/v4/vinyl/${encodeURIComponent(first.album_key)}`
    );
    expect(detailRes.status).toBe(200);
    const detail = await detailRes.json();
    expect(detail.sides.length).toBeGreaterThanOrEqual(1);
    expect(detail.sides[0].side).toBe("A");
    expect(detail.sides[0].tracks.length).toBeGreaterThan(0);
    expect(detail.sides[0].total_duration_ms).toBeGreaterThan(0);
  });

  it("enriches a 3D vinyl pressing via MusicBrainz + Cover Art Archive (back cover & center label) and persists to R2", async () => {
    const mockFetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const s = String(url);
      if (s.includes("/v1/asset/meta/") && (!init?.method || init.method === "GET")) {
        return new Response(null, { status: 404 });
      }
      if (s.includes("/v1/asset/meta/") && init?.method === "PUT") {
        return new Response(JSON.stringify({ ok: true }), { status: 201 });
      }
      if (s.includes("musicbrainz.org/ws/2/release/")) {
        return new Response(
          JSON.stringify({
            releases: [
              {
                id: "rel-ram-2013",
                country: "FR",
                "label-info": [{ "catalog-number": "88883716861", label: { name: "Columbia" } }],
                media: [{ format: "12\" Vinyl" }, { format: "12\" Vinyl" }],
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (s.includes("coverartarchive.org/release/rel-ram-2013")) {
        return new Response(
          JSON.stringify({
            images: [
              { types: ["Back"], thumbnails: { "500": "https://coverartarchive.org/back.jpg" } },
              { types: ["Medium"], thumbnails: { "500": "https://coverartarchive.org/label.jpg" } },
            ],
          }),
          { status: 200 }
        );
      }
      if (s.includes("itunes.apple.com/search")) {
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    sharedCacheClient.setNativeFetch(mockFetch as any);
    browserEnrichment.setNativeFetch(mockFetch as any);
    sharedCacheClient.updateConfig({
      enabled: true,
      worker_url: "https://amdatawrap-cache.example.workers.dev",
      token: "tok",
    });

    const albumKey = "daft punk::random access memories";
    const enrichRes = await handleServerlessApi(
      `/api/v4/vinyl/${encodeURIComponent(albumKey)}/enrich`,
      { method: "POST" }
    );
    expect(enrichRes.status).toBe(200);
    const enriched = await enrichRes.json();

    expect(enriched.has_real_pressing).toBe(true);
    expect(enriched.label_name).toBe("Columbia");
    expect(enriched.catalog_number).toBe("88883716861");
    expect(enriched.country).toBe("FR");
    expect(enriched.disc_count).toBe(2);
    expect(enriched.back_cover_url).toBe("https://coverartarchive.org/back.jpg");
    expect(enriched.medium_label_url).toBe("https://coverartarchive.org/label.jpg");
  });

  it("routes 3D WebGL texture URLs through /api/artwork-proxy and preserves exact turntable groove math", () => {
    const texUrl = artworkFetchUrl("http://coverartarchive.org/release/1/front.jpg", 384);
    expect(texUrl).toBe(
      "/api/artwork-proxy?url=https%3A%2F%2Fcoverartarchive.org%2Frelease%2F1%2Ffront.jpg&w=384&fmt=webp"
    );

    const side = {
      side: "A",
      total_duration_ms: 1_200_000,
      tracks: [{ number: "A1", title: "Track 1", duration_ms: 1_200_000 }],
    };

    expect(radiusForSideTime(side, 0)).toBeCloseTo(GROOVE_OUTER_R, 5);
    expect(radiusForSideTime(side, 1_200_000)).toBeCloseTo(GROOVE_INNER_R, 5);

    const midR = radiusForSideTime(side, 600_000);
    expect(sideTimeForRadius(side, midR)).toBeCloseTo(600_000, 1);
  });
});
