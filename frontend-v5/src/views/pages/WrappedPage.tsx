/**
 * WrappedPage V5.2 — Pro Editorial Retrospective (6 Rich Data-Driven Chapters).
 * Clean dark-cinematic full-stage layout with ambient chapter lighting, real HD artwork,
 * Top 5 podiums, fun equivalents, circadian breakdown, 6-axis Persona, 30s audio soundtrack,
 * Autoplay, and HD PNG Poster / Receipt exports.
 */

import React, { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import {
  ChevronLeft,
  ChevronRight,
  Clock,
  Disc3,
  Download,
  Flame,
  Pause,
  Play,
  Repeat,
  Sparkles,
  Trophy,
  Volume2,
  VolumeX,
} from "lucide-react";
import { API, formatDateFr, formatHours, formatInt } from "../../api/client";
import { playTrack } from "../../audio/playTrack";
import { Cover, Empty, Page } from "../../components/ui";
import { useApi } from "../../hooks/useApi";
import { useT } from "../../i18n";
import { useV4Store } from "../../store/useV4Store";
import { exportWrappedPosterPng, exportWrappedReceiptPng } from "../../utils/wrappedExport";

const CHAPTER_META = [
  { id: "volume", label: "Ouverture", kicker: "CHAPITRE 01 · LE VOLUME SONORE", accent: "#e8873e", glow: "rgba(232,135,62,0.18)" },
  { id: "artist", label: "Artiste N°1", kicker: "CHAPITRE 02 · ARTISTE INCONTESTÉ", accent: "#d96b43", glow: "rgba(217,107,67,0.18)" },
  { id: "album", label: "Album Fétiche", kicker: "CHAPITRE 03 · DISQUE DE CHEVET", accent: "#e5b84b", glow: "rgba(229,184,75,0.18)" },
  { id: "track", label: "Titre & Boucles", kicker: "CHAPITRE 04 · SILLON GRAVÉ EN BOUCLE", accent: "#5ea8a7", glow: "rgba(94,168,167,0.18)" },
  { id: "persona", label: "Rythme & Persona", kicker: "CHAPITRE 05 · CHRONOBIOLOGIE & ARCHÉTYPE", accent: "#8fa27a", glow: "rgba(143,162,122,0.18)" },
  { id: "collector", label: "Édition Collector", kicker: "CHAPITRE 06 · BILAN COLLECTOR", accent: "#c9a86b", glow: "rgba(201,168,107,0.20)" },
];

export const WrappedPage: React.FC = () => {
  const { t, locale } = useT();
  const { data, loading } = useApi<any>(API.wrapped);
  const [slide, setSlide] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [autoplay, setAutoplay] = useState(false);
  const [soundOn, setSoundOn] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const slidesCount = CHAPTER_META.length;

  // Ensure 3D floating gimmick stays disabled in favor of clean pro editorial stage
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("amdw:wrapped-fx", { detail: { active: false } }));
  }, []);

  // Keyboard navigation
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "ArrowRight") {
        setAutoplay(false);
        setSlide((s) => (s + 1) % slidesCount);
      } else if (e.key === "ArrowLeft") {
        setAutoplay(false);
        setSlide((s) => (s - 1 + slidesCount) % slidesCount);
      } else if (e.key === " ") {
        e.preventDefault();
        setAutoplay((a) => !a);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [slidesCount]);

  // Smooth GSAP chapter entrance
  useEffect(() => {
    if (!stageRef.current) return;
    gsap.fromTo(
      stageRef.current,
      { opacity: 0, y: 14 },
      { opacity: 1, y: 0, duration: 0.45, ease: "power3.out" }
    );
  }, [slide]);

  // Autoplay timer
  useEffect(() => {
    if (!autoplay) return;
    const timer = window.setInterval(() => {
      setSlide((s) => (s + 1) % slidesCount);
    }, 7000);
    return () => window.clearInterval(timer);
  }, [autoplay, slidesCount]);

  // Optional 30s preview soundtrack
  useEffect(() => {
    if (!audioRef.current) {
      audioRef.current = new Audio();
      audioRef.current.crossOrigin = "anonymous";
      audioRef.current.volume = 0.42;
      audioRef.current.loop = true;
    }
    const audio = audioRef.current;
    if (!soundOn || !data) {
      audio.pause();
      return;
    }
    const previewUrl = data.top_track?.preview_url || data.top_artist?.preview_url || null;
    if (previewUrl) {
      if (audio.src !== previewUrl) audio.src = previewUrl;
      audio.play().catch(() => {});
    }
    return () => {
      audio.pause();
    };
  }, [soundOn, data]);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
    };
  }, []);

  if (loading && !data) {
    return (
      <Page title="Rétrospective Wrapped" kicker="ÉDITION COLLECTOR">
        <div className="space-y-3 py-8">
          <div className="h-8 w-64 rounded bg-bg-3 animate-pulse" />
          <div className="h-64 w-full rounded-2xl bg-bg-3 animate-pulse" />
        </div>
      </Page>
    );
  }

  if (!data) {
    return (
      <Page title="Rétrospective Wrapped" kicker="ÉDITION COLLECTOR">
        <Empty>Aucune donnée Wrapped disponible. Importe tes écoutes dans Archives.</Empty>
      </Page>
    );
  }

  const chapter = CHAPTER_META[slide];
  const kpis = data.kpis || {};
  const records = data.records || {};
  const topArtist = data.top_artist;
  const topTrack = data.top_track;
  const topAlbum = data.top_album;
  const topLoop = data.top_loop;
  const topPhase = data.top_phase;
  const persona = data.persona;
  const listeningAge = data.listening_age;
  const summary = data.summary_card || {};
  const topArtists: any[] = summary.top_artists || (topArtist ? [topArtist] : []);
  const topTracks: any[] = summary.top_tracks || (topTrack ? [topTrack] : []);
  const topAlbums: any[] = summary.top_albums || (topAlbum ? [topAlbum] : []);
  const timeSlots: any[] = data.rhythm?.time_slots || [];
  const totalMs = kpis.total_ms || 1;
  const openDrawer = useV4Store.getState().openDrawer;

  return (
    <div
      data-testid="wrapped-3d-stage"
      className="relative min-h-[calc(100vh-120px)] bg-[#0b0907]/84 backdrop-blur-md"
      style={{
        backgroundImage: `radial-gradient(ellipse 65% 45% at 75% 22%, ${chapter.glow}, transparent 72%)`,
      }}
    >
      <div className="max-w-[1220px] mx-auto px-4 sm:px-8 pt-5 pb-28 flex flex-col gap-5">
        {/* Top Progress & Editorial Toolbar */}
        <div className="space-y-2.5">
          <div
            className="grid grid-cols-6 gap-2 bg-[#14100d]/95 border border-white/10 rounded-xl px-4 py-2.5"
            role="tablist"
            aria-label="Chapitres Wrapped"
          >
            {CHAPTER_META.map((ch, idx) => (
              <button
                key={ch.id}
                type="button"
                role="tab"
                aria-selected={slide === idx}
                data-testid={`wrapped-chapter-${idx}`}
                onClick={() => {
                  setAutoplay(false);
                  setSlide(idx);
                }}
                className="group text-left focus:outline-none"
              >
                <div className="h-1.5 rounded-full overflow-hidden bg-white/10 mb-1.5">
                  <div
                    className="h-full transition-all duration-500 rounded-full"
                    style={{
                      width: idx <= slide ? "100%" : "0%",
                      backgroundColor: idx === slide ? ch.accent : "rgba(232,135,62,0.55)",
                    }}
                  />
                </div>
                <span
                  className={`hidden sm:block text-[10px] font-mono uppercase tracking-wider truncate transition-colors ${
                    idx === slide ? "text-amber font-semibold" : "text-ink-3 group-hover:text-ink"
                  }`}
                >
                  0{idx + 1}. {ch.label}
                </span>
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 bg-[#14100d]/90 border border-white/10 rounded-xl px-4 py-2">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-amber" />
              <span className="text-xs font-mono uppercase tracking-widest text-amber">
                RÉTROSPECTIVE · {data.period_label || "TOUTES ANNÉES"}
              </span>
              <span className="text-xs text-ink-3">
                · Chapitre {slide + 1}/{slidesCount}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="wrapped-audio-toggle"
                onClick={() => setSoundOn((s) => !s)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                  soundOn
                    ? "bg-amber/20 text-amber border-amber/50"
                    : "bg-bg-3 border-line-2 text-ink-2 hover:text-ink"
                }`}
              >
                {soundOn ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
                {soundOn ? "Extrait 30s ON" : "Son 30s"}
              </button>

              <button
                type="button"
                data-testid="wrapped-autoplay-toggle"
                onClick={() => setAutoplay((a) => !a)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                  autoplay
                    ? "bg-amber text-[#1a0f07] border-amber font-semibold"
                    : "bg-bg-3 border-line-2 text-ink-2 hover:text-ink"
                }`}
              >
                {autoplay ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                {autoplay ? "Pause" : "Autoplay"}
              </button>

              {topTrack && (
                <button
                  type="button"
                  onClick={() =>
                    playTrack({
                      song_name: topTrack.song_name,
                      artist_name: topTrack.artist_name || "",
                      album_name: topTrack.album_name || "",
                      artwork_url: topTrack.artwork_url,
                      track_key: topTrack.track_key,
                      preview_url: topTrack.preview_url,
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs bg-bg-3 border border-line-2 text-ink-2 hover:text-ink"
                >
                  <Play className="w-3.5 h-3.5 text-amber" />
                  {t("wrapped.autoSoundtrack")}
                </button>
              )}

              <button
                type="button"
                data-testid="wrapped-export-poster"
                disabled={exporting}
                onClick={async () => {
                  setExporting(true);
                  try {
                    await exportWrappedPosterPng(data, locale);
                  } finally {
                    setExporting(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs bg-bg-3 border border-line-2 text-ink-2 hover:text-ink disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                Poster PNG
              </button>

              <button
                type="button"
                disabled={exporting}
                onClick={async () => {
                  setExporting(true);
                  try {
                    await exportWrappedReceiptPng(data, locale);
                  } finally {
                    setExporting(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs bg-bg-3 border border-line-2 text-ink-2 hover:text-ink disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                Ticket
              </button>
            </div>
          </div>
        </div>

        {/* Main Editorial Stage */}
        <div
          ref={stageRef}
          key={slide}
          data-testid="wrapped-slide-card"
          className="rounded-2xl border border-white/10 bg-[#130f0c]/95 p-6 sm:p-9 shadow-2xl min-h-[470px] flex flex-col justify-between"
        >
          {/* CHAPTER 01 — VOLUME SONORE & RECORDS */}
          {slide === 0 && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center my-auto">
              <div className="lg:col-span-7 space-y-5">
                <p className="text-xs font-mono uppercase tracking-[0.22em] text-amber">{chapter.kicker}</p>
                <h1 className="text-5xl sm:text-6xl font-display font-bold text-ink tracking-tight leading-none">
                  {formatHours(kpis.total_ms || 0)}
                </h1>
                <p className="text-base text-ink-2 leading-relaxed">
                  Soit <strong className="text-ink">{formatInt(kpis.plays || 0)} écoutes validées</strong> réparties sur{" "}
                  <strong className="text-ink">{formatInt(kpis.active_days || 0)} jours actifs</strong> (
                  {formatInt(kpis.total_sessions || 0)} sessions reconstituées).
                </p>

                {Array.isArray(data.equivalents) && data.equivalents.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
                    {data.equivalents.slice(0, 3).map((eq: any) => (
                      <div key={eq.label} className="rounded-xl bg-white/[0.03] border border-white/10 p-4">
                        <div className="text-[10px] text-ink-3 uppercase font-mono tracking-wider leading-snug">
                          {eq.label}
                        </div>
                        <div className="text-2xl font-display font-bold text-amber num mt-1.5">{eq.value}</div>
                        {eq.detail && <div className="text-[11px] text-ink-3 mt-1">{eq.detail}</div>}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="lg:col-span-5 space-y-3">
                <p className="text-[11px] font-mono uppercase tracking-widest text-ink-3">RECORDS DE LA PÉRIODE</p>
                <div className="rounded-xl bg-white/[0.03] border border-white/10 p-4 flex items-center justify-between">
                  <div>
                    <div className="text-[11px] font-mono uppercase text-ink-3">Plus longue série</div>
                    <div className="text-xl font-display font-bold text-ink mt-0.5">
                      {records.longest_streak?.days || 0} jours consécutifs
                    </div>
                    {records.longest_streak?.start && (
                      <div className="text-[11px] text-ink-3 mt-0.5">
                        {formatDateFr(records.longest_streak.start)} → {formatDateFr(records.longest_streak.end)}
                      </div>
                    )}
                  </div>
                  <Flame className="w-6 h-6 text-amber shrink-0" />
                </div>

                {records.record_day && (
                  <div className="rounded-xl bg-white/[0.03] border border-white/10 p-4 flex items-center justify-between">
                    <div>
                      <div className="text-[11px] font-mono uppercase text-ink-3">Journée record</div>
                      <div className="text-xl font-display font-bold text-amber mt-0.5">
                        {formatHours(records.record_day.total_ms)}
                      </div>
                      <div className="text-[11px] text-ink-3 mt-0.5">
                        {formatDateFr(records.record_day.date)} · {formatInt(records.record_day.plays)} écoutes
                        {records.record_day.top_artist ? ` (${records.record_day.top_artist})` : ""}
                      </div>
                    </div>
                    <Trophy className="w-6 h-6 text-amber shrink-0" />
                  </div>
                )}

                {records.longest_session && (
                  <div className="rounded-xl bg-white/[0.03] border border-white/10 p-4 flex items-center justify-between">
                    <div>
                      <div className="text-[11px] font-mono uppercase text-ink-3">Plus longue session</div>
                      <div className="text-xl font-display font-bold text-ink mt-0.5">
                        {formatHours(records.longest_session.total_ms)}
                      </div>
                      <div className="text-[11px] text-ink-3 mt-0.5">
                        {formatInt(records.longest_session.plays)} titres d'affilée sans pause &gt; 30 min
                      </div>
                    </div>
                    <Clock className="w-6 h-6 text-ink-3 shrink-0" />
                  </div>
                )}
              </div>
            </div>
          )}

          {/* CHAPTER 02 — ARTISTE N°1 & PODIUM */}
          {slide === 1 && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center my-auto">
              <div className="lg:col-span-7 space-y-5">
                <p className="text-xs font-mono uppercase tracking-[0.22em] text-amber">{chapter.kicker}</p>
                {topArtist ? (
                  <>
                    <div className="flex items-center gap-5">
                      <Cover url={topArtist.artwork_url} alt={topArtist.artist_name} size={112} rounded />
                      <div className="min-w-0">
                        <h2 className="text-4xl sm:text-5xl font-display font-bold text-ink truncate">
                          {topArtist.artist_name}
                        </h2>
                        <p className="text-base text-amber font-mono mt-1.5">
                          {formatHours(topArtist.total_ms || 0)} · {formatInt(topArtist.plays || 0)} écoutes
                        </p>
                        <p className="text-xs text-ink-3 mt-1">
                          {((topArtist.total_ms / totalMs) * 100).toFixed(1)} % de ton temps d'écoute ·{" "}
                          {formatInt(topArtist.unique_tracks || 0)} titres · {formatInt(topArtist.unique_albums || 0)} albums
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {topArtist.glory_month && (
                        <div className="rounded-xl bg-white/[0.03] border border-white/10 p-3.5">
                          <div className="text-[10px] font-mono uppercase text-ink-3">Mois de gloire</div>
                          <div className="text-lg font-bold text-ink font-mono mt-1">{topArtist.glory_month.month}</div>
                          <div className="text-xs text-ink-3">
                            {formatHours(topArtist.glory_month.total_ms)} · {formatInt(topArtist.glory_month.plays)} écoutes
                          </div>
                        </div>
                      )}
                      {topArtist.signature_song && (
                        <div className="rounded-xl bg-white/[0.03] border border-white/10 p-3.5">
                          <div className="text-[10px] font-mono uppercase text-ink-3">Titre signature</div>
                          <div className="text-base font-semibold text-ink truncate mt-1">
                            {topArtist.signature_song}
                          </div>
                          {topArtist.first_discovered && (
                            <div className="text-xs text-ink-3">
                              Découvert le {formatDateFr(topArtist.first_discovered)}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <p className="text-sm text-ink-2">Aucun artiste dominant sur cette période.</p>
                )}
              </div>

              <div className="lg:col-span-5 space-y-2.5">
                <p className="text-[11px] font-mono uppercase tracking-widest text-ink-3">TOP 5 ARTISTES</p>
                {topArtists.slice(0, 5).map((a: any, i: number) => {
                  const maxMs = topArtists[0]?.total_ms || 1;
                  const pct = Math.max(6, Math.round(((a.total_ms || 0) / maxMs) * 100));
                  return (
                    <button
                      key={a.artist_group_key || i}
                      type="button"
                      onClick={() => a.artist_group_key && openDrawer({ type: "artist", key: a.artist_group_key })}
                      className="w-full text-left rounded-xl bg-white/[0.03] hover:bg-white/[0.06] border border-white/10 px-3.5 py-2.5 transition-colors"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="font-display text-sm text-ink-3 w-4">{i + 1}</span>
                          <Cover url={a.artwork_url} alt={a.artist_name} size={32} rounded />
                          <span className="text-sm font-medium text-ink truncate">{a.artist_name}</span>
                        </div>
                        <span className="text-xs font-mono text-amber shrink-0">{formatHours(a.total_ms || 0)}</span>
                      </div>
                      <div className="mt-2 h-1 rounded-full bg-white/10 overflow-hidden">
                        <div className="h-full bg-amber rounded-full" style={{ width: `${pct}%` }} />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* CHAPTER 03 — ALBUM FÉTICHE */}
          {slide === 2 && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center my-auto">
              <div className="lg:col-span-6 space-y-5">
                <p className="text-xs font-mono uppercase tracking-[0.22em] text-amber">{chapter.kicker}</p>
                {topAlbum ? (
                  <>
                    <div>
                      <h2 className="text-4xl sm:text-5xl font-display font-bold text-ink leading-tight">
                        {topAlbum.album_name}
                      </h2>
                      <p className="text-lg text-ink-2 mt-1">
                        {topAlbum.artist_name}
                        {topAlbum.release_year ? ` · ${topAlbum.release_year}` : ""}
                      </p>
                    </div>
                    <div className="grid grid-cols-3 gap-3">
                      <div className="rounded-xl bg-white/[0.03] border border-white/10 p-3.5">
                        <div className="text-[10px] font-mono uppercase text-ink-3">Temps cumulé</div>
                        <div className="text-xl font-bold text-amber num mt-1">{formatHours(topAlbum.total_ms || 0)}</div>
                      </div>
                      <div className="rounded-xl bg-white/[0.03] border border-white/10 p-3.5">
                        <div className="text-[10px] font-mono uppercase text-ink-3">Écoutes</div>
                        <div className="text-xl font-bold text-ink num mt-1">{formatInt(topAlbum.plays || 0)}</div>
                      </div>
                      <div className="rounded-xl bg-white/[0.03] border border-white/10 p-3.5">
                        <div className="text-[10px] font-mono uppercase text-ink-3">Pressage</div>
                        <div className="text-xl font-bold text-ink num mt-1">
                          {(topAlbum.unique_tracks || 0) > 12 ? "2×LP" : "1×LP"}
                        </div>
                        <div className="text-[11px] text-ink-3">{topAlbum.unique_tracks || 0} pistes</div>
                      </div>
                    </div>

                    {topAlbums.length > 1 && (
                      <div className="space-y-2 pt-2">
                        <p className="text-[10px] font-mono uppercase tracking-widest text-ink-3">AUTRES DISQUES DE CHEVET</p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          {topAlbums.slice(1, 3).map((alb: any, idx: number) => (
                            <div
                              key={alb.album_group_key || idx}
                              className="rounded-xl bg-white/[0.03] border border-white/10 p-3 flex items-center gap-3"
                            >
                              <Cover url={alb.artwork_url} alt={alb.album_name} size={42} />
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-ink truncate">{alb.album_name}</div>
                                <div className="text-[11px] text-ink-3 truncate">{alb.artist_name}</div>
                                <div className="text-[11px] font-mono text-amber">{formatHours(alb.total_ms || 0)}</div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-sm text-ink-2">Aucun album dominant détecté.</p>
                )}
              </div>

              {/* Clean Vinyl Sleeve + Peeking Disc Showcase */}
              <div className="lg:col-span-6 flex items-center justify-center py-4">
                {topAlbum && (
                  <div className="relative flex items-center pr-16">
                    <div
                      className="w-56 h-56 sm:w-64 sm:h-64 rounded-full bg-[#111] border-4 border-[#1f1c19] shadow-2xl absolute right-0 flex items-center justify-center animate-spin"
                      style={{ animationDuration: "14s" }}
                    >
                      <div className="w-44 h-44 rounded-full border border-white/10 flex items-center justify-center">
                        <div className="w-20 h-20 rounded-full bg-amber flex items-center justify-center">
                          <div className="w-3 h-3 rounded-full bg-[#120e0b]" />
                        </div>
                      </div>
                    </div>
                    <div className="relative z-10 rounded-xl overflow-hidden shadow-2xl border border-white/15">
                      <Cover url={topAlbum.artwork_url} alt={topAlbum.album_name} size={256} />
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* CHAPTER 04 — TITRE N°1 & RECORD DE BOUCLES */}
          {slide === 3 && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center my-auto">
              <div className="lg:col-span-6 space-y-5">
                <p className="text-xs font-mono uppercase tracking-[0.22em] text-amber">{chapter.kicker}</p>
                {topTrack ? (
                  <>
                    <div className="flex items-center gap-4">
                      <Cover url={topTrack.artwork_url} alt={topTrack.song_name} size={96} />
                      <div className="min-w-0">
                        <h2 className="text-3xl sm:text-4xl font-display font-bold text-ink truncate">
                          {topTrack.song_name}
                        </h2>
                        <p className="text-base text-ink-2 truncate">{topTrack.artist_name}</p>
                        <p className="text-sm text-amber font-mono mt-1">
                          {formatInt(topTrack.plays || 0)} écoutes · {formatHours(topTrack.total_ms || 0)}
                        </p>
                      </div>
                    </div>

                    {topLoop && (
                      <div className="rounded-xl bg-white/[0.04] border border-amber/30 p-4 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-[10px] font-mono uppercase tracking-wider text-amber flex items-center gap-1.5">
                            <Repeat className="w-3.5 h-3.5" /> RECORD ABSOLU EN BOUCLE
                          </div>
                          <div className="text-lg font-display font-bold text-ink truncate mt-1">
                            {topLoop.song_name}
                          </div>
                          <div className="text-xs text-ink-3">
                            {topLoop.artist_name} · <strong className="text-amber">{topLoop.max_consecutive}× d'affilée</strong>
                            {data.total_loops ? ` (${formatInt(data.total_loops)} boucles au total)` : ""}
                          </div>
                        </div>
                        <Disc3 className="w-7 h-7 text-amber/70 shrink-0" />
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-sm text-ink-2">Aucun titre dominant sur cette période.</p>
                )}
              </div>

              <div className="lg:col-span-6 space-y-2.5">
                <p className="text-[11px] font-mono uppercase tracking-widest text-ink-3">TOP 5 TITRES</p>
                {topTracks.slice(0, 5).map((tr: any, i: number) => (
                  <div
                    key={tr.track_key || i}
                    className="rounded-xl bg-white/[0.03] border border-white/10 px-3.5 py-2.5 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="font-display text-sm text-ink-3 w-4">{i + 1}</span>
                      <Cover url={tr.artwork_url} alt={tr.song_name} size={36} />
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-ink truncate">{tr.song_name}</div>
                        <div className="text-[11px] text-ink-3 truncate">{tr.artist_name}</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className="text-xs font-mono text-amber">{formatInt(tr.plays || 0)} éc.</span>
                      <button
                        type="button"
                        onClick={() =>
                          playTrack({
                            song_name: tr.song_name,
                            artist_name: tr.artist_name || "",
                            album_name: tr.album_name || "",
                            artwork_url: tr.artwork_url,
                            track_key: tr.track_key,
                            preview_url: tr.preview_url,
                          })
                        }
                        aria-label={`Lire ${tr.song_name}`}
                        className="w-7 h-7 rounded-full bg-white/10 hover:bg-amber hover:text-[#1a0f07] flex items-center justify-center transition-colors"
                      >
                        <Play className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* CHAPTER 05 — CHRONOBIOLOGIE, OBSESSION & PERSONA */}
          {slide === 4 && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center my-auto">
              <div className="lg:col-span-6 space-y-5">
                <p className="text-xs font-mono uppercase tracking-[0.22em] text-amber">{chapter.kicker}</p>
                <div>
                  <h2 className="text-3xl sm:text-4xl font-display font-bold text-ink">
                    {persona?.title || "L'Explorateur Sonore"}
                  </h2>
                  {persona?.tagline && (
                    <p className="text-sm italic text-amber mt-1">{persona.tagline}</p>
                  )}
                  {persona?.description && (
                    <p className="text-xs text-ink-2 mt-2 leading-relaxed">{persona.description}</p>
                  )}
                </div>

                {topPhase && (
                  <div className="rounded-xl bg-white/[0.04] border border-white/10 p-4">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-amber">
                      PHASE OBSESSIONNELLE (14 JOURS)
                    </div>
                    <div className="flex items-baseline justify-between mt-1">
                      <span className="text-xl font-display font-bold text-ink">{topPhase.artist_name}</span>
                      <span className="text-xs font-mono text-amber">×{topPhase.lift} lift</span>
                    </div>
                    <p className="text-xs text-ink-3 mt-1">
                      {topPhase.window_share_pct} % de tes écoutes du {formatDateFr(topPhase.start_date)} au{" "}
                      {formatDateFr(topPhase.end_date)} ({formatInt(topPhase.plays)} écoutes)
                    </p>
                  </div>
                )}
              </div>

              <div className="lg:col-span-6 space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-xl bg-white/[0.03] border border-white/10 p-4">
                    <div className="text-[10px] font-mono uppercase text-ink-3">Heure de pointe</div>
                    <div className="text-2xl font-display font-bold text-amber num mt-1">
                      {String(data.rhythm?.peak_hour ?? 17).padStart(2, "0")}h00
                    </div>
                  </div>
                  <div className="rounded-xl bg-white/[0.03] border border-white/10 p-4">
                    <div className="text-[10px] font-mono uppercase text-ink-3">Âge musical</div>
                    <div className="text-2xl font-display font-bold text-ink num mt-1">
                      {listeningAge?.age ? `${listeningAge.age} ans` : "—"}
                    </div>
                    {listeningAge?.heart_decade && (
                      <div className="text-[11px] text-ink-3">Décennie : {listeningAge.heart_decade}</div>
                    )}
                  </div>
                </div>

                {timeSlots.length > 0 && (
                  <div className="rounded-xl bg-white/[0.03] border border-white/10 p-4 space-y-2.5">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-ink-3">
                      MOMENTS DE LA JOURNÉE
                    </div>
                    {timeSlots.map((slot: any) => (
                      <div key={slot.label} className="space-y-1">
                        <div className="flex justify-between text-xs">
                          <span className="text-ink-2">{slot.label}</span>
                          <span className="font-mono text-ink">
                            {slot.share_pct} % ({slot.value} h)
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                          <div className="h-full bg-amber rounded-full" style={{ width: `${slot.share_pct}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* CHAPTER 06 — ÉDITION COLLECTOR & EXPORT */}
          {slide === 5 && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center my-auto">
              <div className="lg:col-span-5 space-y-4">
                <p className="text-xs font-mono uppercase tracking-[0.22em] text-amber">{chapter.kicker}</p>
                <h2 className="text-3xl sm:text-4xl font-display font-bold text-ink leading-tight">
                  Ton édition collector est prête.
                </h2>
                <p className="text-sm text-ink-2 leading-relaxed">
                  Exporte ton bilan au format Poster HD ou Ticket de caisse rétro, générés 100 % localement sur ton
                  appareil.
                </p>
                <div className="flex flex-wrap gap-2.5 pt-2">
                  <button
                    type="button"
                    disabled={exporting}
                    onClick={async () => {
                      setExporting(true);
                      try {
                        await exportWrappedPosterPng(data, locale);
                      } finally {
                        setExporting(false);
                      }
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber text-[#1a0f07] text-xs font-semibold hover:opacity-90 disabled:opacity-50"
                  >
                    <Download className="w-4 h-4" />
                    Exporter Poster PNG (HD)
                  </button>
                  <button
                    type="button"
                    disabled={exporting}
                    onClick={async () => {
                      setExporting(true);
                      try {
                        await exportWrappedReceiptPng(data, locale);
                      } finally {
                        setExporting(false);
                      }
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/10 border border-white/15 text-ink text-xs font-medium hover:border-amber/60 disabled:opacity-50"
                  >
                    <Download className="w-4 h-4" />
                    Exporter Ticket PNG
                  </button>
                </div>
              </div>

              <div className="lg:col-span-7 rounded-2xl bg-[#0d0a08] border border-amber/35 p-6 space-y-4 shadow-xl">
                <div className="flex items-center justify-between border-b border-white/10 pb-3">
                  <div>
                    <div className="text-[10px] font-mono uppercase tracking-widest text-amber">
                      AMDATAWRAP · PRESSING COLLECTOR
                    </div>
                    <div className="text-lg font-display font-bold text-ink mt-0.5">
                      {data.period_label || "Tout l'historique"}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-xl font-display font-bold text-amber num">
                      {formatHours(kpis.total_ms || 0)}
                    </div>
                    <div className="text-[11px] font-mono text-ink-3">{formatInt(kpis.plays || 0)} écoutes</div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-mono uppercase text-ink-3">TOP 5 ARTISTES</div>
                    {topArtists.slice(0, 5).map((a: any, i: number) => (
                      <div key={a.artist_group_key || i} className="flex justify-between gap-2">
                        <span className="text-ink truncate">
                          {i + 1}. {a.artist_name}
                        </span>
                        <span className="font-mono text-ink-3 shrink-0">{formatHours(a.total_ms || 0)}</span>
                      </div>
                    ))}
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-mono uppercase text-ink-3">TOP 5 TITRES</div>
                    {topTracks.slice(0, 5).map((tr: any, i: number) => (
                      <div key={tr.track_key || i} className="flex justify-between gap-2">
                        <span className="text-ink truncate">
                          {i + 1}. {tr.song_name}
                        </span>
                        <span className="font-mono text-ink-3 shrink-0">{formatInt(tr.plays || 0)} éc.</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-white/10 text-[11px] font-mono text-ink-3">
                  <span>Archétype : {persona?.title || "L'Explorateur Sonore"}</span>
                  <span>Pic : {String(data.rhythm?.peak_hour ?? 17).padStart(2, "0")}h00</span>
                  <span>Album N°1 : {topAlbum?.album_name || "—"}</span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Bottom Chapter Controls */}
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            data-testid="wrapped-prev"
            onClick={() => {
              setAutoplay(false);
              setSlide((s) => (s - 1 + slidesCount) % slidesCount);
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#14100d] border border-white/15 text-xs font-medium text-ink hover:border-amber/60"
          >
            <ChevronLeft className="w-4 h-4" />
            Précédent
          </button>

          <span className="text-xs font-mono text-ink-3 bg-[#14100d] border border-white/10 rounded-full px-4 py-1.5 hidden sm:inline">
            Navigation clavier ← / → · Espace pour Autoplay
          </span>

          <button
            type="button"
            data-testid="wrapped-next"
            onClick={() => {
              setAutoplay(false);
              setSlide((s) => (s + 1) % slidesCount);
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber text-[#1a0f07] text-xs font-semibold hover:opacity-90"
          >
            Suivant
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
