import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { serverlessDb } from "../serverless/db";
import { handleServerlessApi } from "../serverless/router";

describe("Serverless Complete Analytics, Filters & Multi-Profile Parity", () => {
  beforeEach(async () => {
    await serverlessDb.resetAll();
    await handleServerlessApi("/api/demo/load", { method: "POST" });
  });

  it("computes complete Science metrics (Eddington, Gini/Lorenz, Shannon, Entropy by Device, Survival, Bridges)", async () => {
    const res = await handleServerlessApi("/api/v3/analytics/science");
    expect(res.status).toBe(200);
    const sci = await res.json();

    expect(sci.eddington.eddington).toBeGreaterThan(0);
    expect(sci.eddington.next_target).toBe(sci.eddington.eddington + 1);
    expect(sci.gini_artists.gini).toBeGreaterThanOrEqual(0);
    expect(sci.gini_artists.gini).toBeLessThanOrEqual(1);
    expect(sci.gini_artists.lorenz.length).toBeGreaterThan(2);
    expect(sci.shannon_entropy.bits).toBeGreaterThan(0);
    expect(sci.shannon_entropy.perplexity).toBeGreaterThan(1);

    // Entropy by device
    expect(sci.entropy_by_device.length).toBeGreaterThanOrEqual(3);
    expect(sci.entropy_by_device[0].device).toBeTruthy();
    expect(sci.entropy_by_device[0].entropy_bits).toBeGreaterThan(0);

    // Artist survival archetypes & curve
    expect(sci.survival.curve).toHaveLength(13);
    expect(sci.survival.curve[0].retention_pct).toBe(100);
    expect(sci.survival.artists.length).toBeGreaterThan(0);
    expect(Object.values(sci.survival.counts).reduce((a: any, b: any) => a + b, 0)).toBeGreaterThan(0);

    // Bridge artists & transitions
    expect(sci.bridge_artists.length).toBeGreaterThan(0);
    expect(sci.bridge_artists[0].connected_genres.length).toBeGreaterThan(0);
    expect(sci.top_transitions.length).toBeGreaterThan(0);
  });

  it("computes Camelot wheel, 8-tier Iceberg, Emotional Compass, Atlas, Galaxy, Eras, Persona & Wrapped", async () => {
    const camelot = await (await handleServerlessApi("/api/v3/analytics/camelot")).json();
    expect(camelot.cells.length).toBeGreaterThan(0);
    expect(camelot.wheel.length).toBe(camelot.cells.length);
    expect(camelot.dominant?.code).toBeTruthy();

    const iceberg = await (await handleServerlessApi("/api/v3/analytics/iceberg")).json();
    expect(iceberg.tiers).toHaveLength(8);
    expect(iceberg.obscurity_index).toBeGreaterThan(0);
    expect(iceberg.verdict).toBeTruthy();

    const compass = await (await handleServerlessApi("/api/v3/analytics/compass")).json();
    expect(compass.quadrants).toHaveLength(4);
    expect(compass.points.length).toBeGreaterThan(0);
    const totalShare = compass.quadrants.reduce((s: number, q: any) => s + q.share_pct, 0);
    expect(totalShare).toBeGreaterThan(99);
    expect(totalShare).toBeLessThanOrEqual(101);

    const atlas = await (await handleServerlessApi("/api/v3/analytics/atlas")).json();
    expect(atlas.nodes.length).toBeGreaterThanOrEqual(5);
    expect(atlas.countries.length).toBeGreaterThanOrEqual(4);

    const galaxy = await (await handleServerlessApi("/api/analytics/galaxy")).json();
    expect(galaxy.nodes.length).toBeGreaterThanOrEqual(5);
    expect(galaxy.edges.length).toBeGreaterThan(0);

    const eras = await (await handleServerlessApi("/api/v3/analytics/eras")).json();
    expect(eras.eras.length).toBeGreaterThanOrEqual(2);

    const persona = await (await handleServerlessApi("/api/analytics/persona")).json();
    expect(persona.persona.radial_scores).toHaveLength(5);
    expect(persona.listening_age.age).toBeGreaterThan(10);
    expect(persona.listening_age.decades.length).toBeGreaterThan(0);

    const wrapped = await (await handleServerlessApi("/api/analytics/wrapped")).json();
    expect(wrapped.equivalents).toHaveLength(3);
    expect(wrapped.top_artist.signature_song).toBeTruthy();
    expect(wrapped.top_artist.glory_month).toBeTruthy();
  });

  it("computes Behavior obsession phases (14-day spike) and Apple Music lyrics stats", async () => {
    // Inject a strong 14-day obsession spike + lyric events
    const active = serverlessDb.getActiveProfile()!;
    const spikeEvents = Array.from({ length: 30 }, (_, i) => ({
      source_provider: "apple_music",
      started_at_local: `2025-02-${String(1 + (i % 10)).padStart(2, "0")}T20:${String(i % 60).padStart(2, "0")}:00`,
      date: `2025-02-${String(1 + (i % 10)).padStart(2, "0")}`,
      month: "2025-02",
      year: 2025,
      hour: 20,
      dow: 5,
      play_duration_ms: 240_000,
      media_duration_ms: 240_000,
      completion_ratio: 1,
      end_reason_type: "NATURAL_END_OF_TRACK",
      device_label: "iPhone 15 Pro",
      container_type: "Album",
      playlist_name: null,
      offline: false,
      incognito: false,
      shuffle: false,
      audio_quality: "Lossless",
      track_key: "justice::genesis::cross",
      song_name: "Genesis",
      artist_name: "Justice",
      artist_group_key: "justice",
      album_name: "Cross",
      album_group_key: "justice::cross",
      genre: "Electronic",
      release_year: 2007,
    }));

    serverlessDb.addImportedBatch({
      profileId: active.id,
      provider: "apple_music",
      filename: "obsession_and_lyrics.csv",
      events: spikeEvents,
      lyricEvents: [
        {
          date: "2025-02-01",
          month: "2025-02",
          year: 2025,
          track_key: "justice::genesis::cross",
          song_name: "Genesis",
          artist_name: "Justice",
          album_name: "Cross",
          display_type: "TIME_SYNCED",
          display_language: "en",
        },
        {
          date: "2025-02-02",
          month: "2025-02",
          year: 2025,
          track_key: "justice::genesis::cross",
          song_name: "Genesis",
          artist_name: "Justice",
          album_name: "Cross",
          display_type: "TIME_SYNCED",
          display_language: "fr",
        },
      ],
    });

    const beh = await (await handleServerlessApi("/api/analytics/behavior")).json();
    expect(beh.end_reasons.length).toBeGreaterThan(0);
    expect(beh.phases.length).toBeGreaterThan(0);
    expect(beh.phases.some((p: any) => p.artist_group_key === "justice" && p.lift >= 1.5)).toBe(true);
    expect(beh.lyrics.total_views).toBe(2);
    expect(beh.lyrics.top_tracks[0].song_name).toBe("Genesis");

    const caps = await (await handleServerlessApi("/api/v4/profile/capabilities")).json();
    expect(caps.has_lyrics_events).toBe(true);
  });

  it("applies all global filters accurately (year, genre, device, skip_mode, offline) and supports merged profiles", async () => {
    const allOv = await (await handleServerlessApi("/api/analytics/overview?skip_mode=all")).json();
    const lastfmOv = await (await handleServerlessApi("/api/analytics/overview?skip_mode=lastfm")).json();
    expect(allOv.kpis.plays).toBeGreaterThan(lastfmOv.kpis.plays);

    const y2023 = await (await handleServerlessApi("/api/analytics/overview?period_mode=year&year=2023")).json();
    expect(y2023.kpis.plays).toBeGreaterThan(0);
    expect(y2023.kpis.plays).toBeLessThan(lastfmOv.kpis.plays);

    const jazzOv = await (await handleServerlessApi("/api/analytics/overview?genre=Jazz")).json();
    expect(jazzOv.top_artists).toHaveLength(1);
    expect(jazzOv.top_artists[0].artist_name).toBe("Miles Davis");

    const offlineOv = await (await handleServerlessApi("/api/analytics/overview?offline=true")).json();
    expect(offlineOv.kpis.plays).toBe(offlineOv.kpis.offline_plays);

    // Multi-profile + merged profile
    const p1 = serverlessDb.getActiveProfile()!;
    const p2Res = await handleServerlessApi("/api/v4/profiles", {
      method: "POST",
      body: JSON.stringify({ name: "Second Profil" }),
    });
    const p2 = (await p2Res.json()).profile;
    serverlessDb.addImportedBatch({
      profileId: p2.id,
      provider: "spotify",
      filename: "p2.json",
      events: [
        {
          source_provider: "spotify",
          started_at_local: "2024-11-10T10:00:00",
          date: "2024-11-10",
          month: "2024-11",
          year: 2024,
          hour: 10,
          dow: 6,
          play_duration_ms: 210_000,
          media_duration_ms: 210_000,
          completion_ratio: 1,
          end_reason_type: "trackdone",
          device_label: "Desktop",
          container_type: "Album",
          playlist_name: null,
          offline: false,
          incognito: false,
          shuffle: false,
          audio_quality: null,
          track_key: "air::sexy boy::moon safari",
          song_name: "Sexy Boy",
          artist_name: "Air",
          artist_group_key: "air",
          album_name: "Moon Safari",
          album_group_key: "air::moon safari",
          genre: "Electronic",
          release_year: 1998,
        },
      ],
    });

    const mergedRes = await handleServerlessApi("/api/v4/profiles", {
      method: "POST",
      body: JSON.stringify({ name: "Fusion", kind: "merged", merged_profile_ids: [p1.id, p2.id] }),
    });
    const merged = (await mergedRes.json()).profile;
    const mergedOv = await (
      await handleServerlessApi(`/api/analytics/overview?profile_id=${merged.id}`)
    ).json();
    expect(mergedOv.kpis.plays).toBe(lastfmOv.kpis.plays + 1);
  });
});
