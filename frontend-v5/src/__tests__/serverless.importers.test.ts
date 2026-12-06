import "fake-indexeddb/auto";
import { zipSync, strToU8 } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import { serverlessDb } from "../serverless/db";
import { parseImportedFile, previewImportedFile } from "../serverless/importers";
import { handleServerlessApi } from "../serverless/router";

/** Builds a minimal valid OOXML .xlsx binary using fflate (identical structure to Deezer RGPD exports). */
function buildMiniXlsx(headers: string[], rows: string[][]): Uint8Array {
  const strings: string[] = [];
  const strIndex = (s: string) => {
    const idx = strings.indexOf(s);
    if (idx >= 0) return idx;
    strings.push(s);
    return strings.length - 1;
  };

  const allRows = [headers, ...rows];
  const colLetter = (i: number) => String.fromCharCode(65 + i);
  const sheetRowsXml = allRows
    .map((r, rIdx) => {
      const cells = r
        .map((val, cIdx) => {
          const ref = `${colLetter(cIdx)}${rIdx + 1}`;
          if (/^-?\d+(\.\d+)?$/.test(val)) {
            return `<c r="${ref}"><v>${val}</v></c>`;
          }
          const si = strIndex(val);
          return `<c r="${ref}" t="s"><v>${si}</v></c>`;
        })
        .join("");
      return `<row r="${rIdx + 1}">${cells}</row>`;
    })
    .join("");

  const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">
${strings.map((s) => `<si><t>${s}</t></si>`).join("")}
</sst>`;

  const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${sheetRowsXml}</sheetData>
</worksheet>`;

  return zipSync({
    "xl/sharedStrings.xml": strToU8(sharedStringsXml),
    "xl/worksheets/sheet1.xml": strToU8(sheetXml),
  });
}

describe("Serverless Multi-Platform Importers (Apple, Spotify, Deezer, YouTube Music, Tidal, Backup)", () => {
  beforeEach(async () => {
    await serverlessDb.resetAll();
  });

  it("imports Apple Music ZIP with Play Activity, Track Identifier, and LYRIC_DISPLAY events", async () => {
    const playCsv = [
      "Event Type,Song Name,Artist Name,Album Name,Event Start Timestamp,Play Duration Milliseconds,Media Duration In Milliseconds,Genre,Device Type,Track Identifier,Display Type,Display Language",
      "PLAY_END,Get Lucky,Daft Punk,Random Access Memories,2024-05-01T18:30:00Z,369000,369000,Electronic,iPhone 15,1440818890,,",
      "PLAY_END,Instant Crush,Daft Punk,Random Access Memories,2024-05-01T18:37:00Z,337000,337000,Electronic,iPhone 15,1440818891,,",
      "LYRIC_DISPLAY,Get Lucky,Daft Punk,Random Access Memories,2024-05-01T18:31:00Z,,,,,,TIME_SYNCED,en",
      "LYRIC_DISPLAY,Get Lucky,Daft Punk,Random Access Memories,2024-05-02T19:00:00Z,,,,,,TIME_SYNCED,fr",
    ].join("\n");

    const zipped = zipSync({ "Apple Music Play Activity.csv": strToU8(playCsv) });
    const file = new File([zipped], "Apple Media Services information.zip", { type: "application/zip" });

    const preview = await previewImportedFile(file);
    expect(preview.detected_provider).toBe("apple_music");
    expect(preview.estimated_events).toBe(2);

    const parsed = await parseImportedFile(file);
    expect(parsed.events).toHaveLength(2);
    expect(parsed.lyricEvents).toHaveLength(2);
    const firstKey = parsed.events[0].track_key;
    expect(parsed.tracks[firstKey]?.apple_song_id).toBe("1440818890");
  });

  it("imports Spotify ZIP with both Extended Streaming History and legacy Account Data JSON", async () => {
    const ext = JSON.stringify([
      {
        ts: "2024-06-15T21:10:00Z",
        ms_played: 240000,
        master_metadata_track_name: "Money Trees",
        master_metadata_album_artist_name: "Kendrick Lamar",
        master_metadata_album_album_name: "good kid, m.A.A.d city",
        spotify_track_uri: "spotify:track:2HbKqm4o0w5wEeEFXm2sD4",
        reason_end: "trackdone",
        platform: "iOS",
        offline: true,
        incognito_mode: false,
        shuffle: true,
      },
    ]);
    const legacy = JSON.stringify([
      {
        endTime: "2024-06-16 14:20",
        artistName: "Stromae",
        trackName: "Papaoutai",
        msPlayed: 232000,
      },
    ]);

    const zipped = zipSync({
      "Spotify Extended Streaming History/Streaming_History_Audio_2024.json": strToU8(ext),
      "MyData/StreamingHistory0.json": strToU8(legacy),
    });
    const file = new File([zipped], "my_spotify_data.zip", { type: "application/zip" });
    const parsed = await parseImportedFile(file);

    expect(parsed.provider).toBe("spotify");
    expect(parsed.events).toHaveLength(2);
    expect(parsed.events.some((e) => e.song_name === "Money Trees" && e.offline && e.shuffle)).toBe(true);
    expect(parsed.events.some((e) => e.song_name === "Papaoutai" && e.artist_name === "Stromae")).toBe(true);
  });

  it("imports Deezer RGPD .xlsx with French headers, rejects IP column strictly, and imputes -1 duration", async () => {
    const xlsxBytes = buildMiniXlsx(
      ["Titre de la chanson", "Artiste", "Album", "Date d'écoute", "Temps d'écoute", "Plateforme", "ISRC", "Adresse IP"],
      [
        ["Formidable", "Stromae", "Racine Carrée", "2024-04-10 20:15:00", "213", "iOS", "BEI541300002", "192.168.1.42"],
        ["Tous les mêmes", "Stromae", "Racine Carrée", "2024-04-10 20:20:00", "-1", "Web", "BEI541300003", "192.168.1.42"],
      ]
    );
    const file = new File([xlsxBytes as BlobPart], "deezer-data.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });

    const preview = await previewImportedFile(file);
    expect(preview.detected_provider).toBe("deezer");
    expect(preview.estimated_events).toBe(2);
    expect(preview.warnings.some((w) => w.includes("Adresse IP"))).toBe(true);

    const parsed = await parseImportedFile(file);
    expect(parsed.rejected_ip_columns).toContain("Adresse IP");
    expect(parsed.events).toHaveLength(2);
    expect(parsed.events[0].play_duration_ms).toBe(213_000);
    expect(parsed.events[1].play_duration_ms).toBe(180_000); // imputed from -1
    expect(parsed.tracks[parsed.events[0].track_key]?.isrc).toBe("BEI541300002");
  });

  it("imports YouTube Music Google Takeout JSON & HTML, strips multilingual prefixes, filters non-music, and extracts videoId", async () => {
    const takeoutJson = JSON.stringify([
      {
        header: "YouTube\u00a0Music",
        title: "Vous avez regardé Let It Happen",
        titleUrl: "https://music.youtube.com/watch?v=pFptt7Cargc",
        subtitles: [{ name: "Tame Impala - Sujet" }],
        time: "2024-07-20T17:00:00.000Z",
      },
      {
        header: "YouTube",
        title: "Watched Random Cooking Vlog",
        titleUrl: "https://www.youtube.com/watch?v=abcdefghijk",
        subtitles: [{ name: "Chef Channel" }],
        time: "2024-07-20T18:00:00.000Z",
      },
      {
        header: "YouTube",
        title: "Watched Time",
        titleUrl: "https://www.youtube.com/watch?v=JwYX52BP2Sk",
        subtitles: [{ name: "Pink Floyd - Topic" }],
        time: "2024-07-20T19:00:00.000Z",
      },
    ]);

    const jsonFile = new File([takeoutJson], "watch-history.json", { type: "application/json" });
    const parsedJson = await parseImportedFile(jsonFile);
    expect(parsedJson.provider).toBe("youtube_music");
    expect(parsedJson.events).toHaveLength(2); // non-music vlog filtered out
    expect(parsedJson.events[0].song_name).toBe("Let It Happen");
    expect(parsedJson.events[0].artist_name).toBe("Tame Impala");
    expect(parsedJson.tracks[parsedJson.events[0].track_key]?.youtube_video_id).toBe("pFptt7Cargc");
    expect(parsedJson.tracks[parsedJson.events[1].track_key]?.youtube_video_id).toBe("JwYX52BP2Sk");

    // HTML Takeout format
    const takeoutHtml = `
      <div class="outer-cell">
        <p class="mdl-typography--title">YouTube&nbsp;Music</p>
        <div class="content-cell">Vous avez regardé <a href="https://music.youtube.com/watch?v=5NV6Rdv1a3I">Get Lucky</a><br><a href="https://www.youtube.com/channel/1">Daft Punk - Topic</a><br>2024-08-01T15:00:00Z</div>
      </div>
    `;
    const htmlFile = new File([takeoutHtml], "watch-history.html", { type: "text/html" });
    const parsedHtml = await parseImportedFile(htmlFile);
    expect(parsedHtml.provider).toBe("youtube_music");
    expect(parsedHtml.events).toHaveLength(1);
    expect(parsedHtml.events[0].song_name).toBe("Get Lucky");
    expect(parsedHtml.events[0].artist_name).toBe("Daft Punk");
    expect(parsedHtml.tracks[parsedHtml.events[0].track_key]?.youtube_video_id).toBe("5NV6Rdv1a3I");
  });

  it("imports Tidal semicolon-delimited CSV with audio quality and ISRC", async () => {
    const csv = [
      "Title;Artist;Album;Duration (s);Date;Audio Quality;ISRC",
      "So What;Miles Davis;Kind of Blue;562;2024-09-01T22:00:00Z;HI_RES_LOSSLESS;USSM19904338",
    ].join("\n");

    const file = new File([csv], "tidal_export.csv", { type: "text/csv" });
    const parsed = await parseImportedFile(file);
    expect(parsed.provider).toBe("tidal");
    expect(parsed.events).toHaveLength(1);
    expect(parsed.events[0].play_duration_ms).toBe(562_000);
    expect(parsed.events[0].audio_quality).toBe("HI_RES_LOSSLESS");
    expect(parsed.tracks[parsed.events[0].track_key]?.isrc).toBe("USSM19904338");
  });

  it("exports a profile backup JSON and re-imports it cleanly via /api/v4/profiles/import-backup", async () => {
    await handleServerlessApi("/api/demo/load", { method: "POST" });
    const profiles = (await (await handleServerlessApi("/api/v4/profiles")).json()).profiles;
    const pid = profiles[0].id;

    const exportRes = await handleServerlessApi(`/api/v4/profiles/${pid}/export`);
    expect(exportRes.status).toBe(200);
    const backupText = await exportRes.text();
    const backupObj = JSON.parse(backupText);
    expect(backupObj.format).toBe("amdatawrap-backup-v4");
    expect(backupObj.events.length).toBeGreaterThan(500);

    await serverlessDb.resetAll();
    const fd = new FormData();
    fd.append("file", new File([backupText], "my-backup.json", { type: "application/json" }));
    const importRes = await handleServerlessApi("/api/v4/profiles/import-backup", {
      method: "POST",
      body: fd,
    });
    expect(importRes.status).toBe(200);
    const imp = await importRes.json();
    expect(imp.ok).toBe(true);
    expect(imp.inserted).toBe(backupObj.events.length);
  });
});
