import "fake-indexeddb/auto";
import { zipSync, strToU8 } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import { serverlessDb } from "../serverless/db";
import { handleServerlessApi } from "../serverless/router";

describe("Serverless IndexedDB Reload Persistence, Concurrency & Deduplication", () => {
  beforeEach(async () => {
    await serverlessDb.resetAll();
  });

  it("reports exact inserted_events & skipped_duplicates and persists across a cold reload with parallel startup fetches", async () => {
    const csv = [
      "Song Name,Artist Name,Album Name,Event Start Timestamp,Play Duration Milliseconds,Media Duration In Milliseconds,Genre,Device Type,Event Type,Media Type",
      "Get Lucky,Daft Punk,Random Access Memories,2024-05-01T18:30:00Z,369000,369000,Electronic,iPhone,PLAY_END,AUDIO",
      "Instant Crush,Daft Punk,Random Access Memories,2024-05-01T18:37:00Z,337000,337000,Electronic,iPhone,PLAY_END,AUDIO",
    ].join("\n");
    const zipped = zipSync({ "Apple Music Play Activity.csv": strToU8(csv) });
    const file = new File([zipped as BlobPart], "Apple Media Services information.zip", {
      type: "application/zip",
    });

    // 1. First import
    const fd1 = new FormData();
    fd1.append("file", file);
    fd1.append("profile_name", "Mon Apple Music");
    const res1 = await handleServerlessApi("/api/v4/import", { method: "POST", body: fd1 });
    expect(res1.status).toBe(200);
    const body1 = await res1.json();
    expect(body1.ok).toBe(true);
    expect(body1.detected_platform).toBe("Apple Music");
    expect(body1.inserted_events).toBe(2);
    expect(body1.skipped_duplicates).toBe(0);

    // 2. Re-import same ZIP into the same profile -> 0 inserted, 2 duplicates skipped
    const fd2 = new FormData();
    fd2.append("file", file);
    fd2.append("profile_id", String(body1.profile_id));
    const res2 = await handleServerlessApi("/api/v4/import", { method: "POST", body: fd2 });
    const body2 = await res2.json();
    expect(body2.inserted_events).toBe(0);
    expect(body2.skipped_duplicates).toBe(2);

    // 3. Simulate a full browser page reload (clear ALL in-memory state!)
    serverlessDb.unloadMemoryCacheForTest();
    expect(serverlessDb.events).toHaveLength(0);
    expect(serverlessDb.profiles).toHaveLength(0);

    // 4. Fire 5 parallel startup requests simultaneously (just like App.tsx on reload)
    const [healthRes, profilesRes, filtersRes, overviewRes, crateRes] = await Promise.all([
      handleServerlessApi("/api/health"),
      handleServerlessApi("/api/v4/profiles"),
      handleServerlessApi("/api/filters"),
      handleServerlessApi("/api/analytics/overview"),
      handleServerlessApi("/api/v4/vinyl/crate"),
    ]);

    const health = await healthRes.json();
    const profiles = await profilesRes.json();
    const filters = await filtersRes.json();
    const overview = await overviewRes.json();
    const crate = await crateRes.json();

    expect(health.has_data).toBe(true);
    expect(profiles.profiles).toHaveLength(1);
    expect(profiles.profiles[0].name).toBe("Mon Apple Music");
    expect(profiles.profiles[0].events_count).toBe(2);
    expect(filters.years).toContain(2024);
    expect(overview.kpis.plays).toBe(2);
    expect(crate.items).toHaveLength(1);
    expect(crate.items[0].album_name).toBe("Random Access Memories");
  });

  it("persists demo dataset and profile deletion across cold reload", async () => {
    await handleServerlessApi("/api/demo/load", { method: "POST" });
    serverlessDb.unloadMemoryCacheForTest();

    const ov = await (await handleServerlessApi("/api/analytics/overview")).json();
    expect(ov.kpis.plays).toBeGreaterThan(500);

    const profiles = (await (await handleServerlessApi("/api/v4/profiles")).json()).profiles;
    await handleServerlessApi(`/api/v4/profiles/${profiles[0].id}`, { method: "DELETE" });

    serverlessDb.unloadMemoryCacheForTest();
    const afterDel = await (await handleServerlessApi("/api/v4/profiles")).json();
    expect(afterDel.profiles).toHaveLength(0);
  });
});
