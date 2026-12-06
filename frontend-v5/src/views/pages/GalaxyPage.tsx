/**
 * GalaxyPage V5 — Orbital Listening Constellation (Anti-Collision).
 * - Ring 0 (Center): #1 Artist
 * - Ring 1 (Inner Orbit): Top 2–7 core artists (evenly spaced, zero overlap)
 * - Ring 2 (Middle Orbit): Top 8–19 regular artists (evenly spaced, zero overlap)
 * - Ring 3 (Outer Orbit): Top 20–40 satellites (evenly spaced, zero overlap)
 * - Smart coloring: uses genre clusters when >= 40% of artists have real genres,
 *   otherwise uses clean orbital tier colors (no giant "Unknown" blob!).
 * - Co-listening arcs shown on hover/selection + rich side inspector.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Compass, ExternalLink, Minus, Play, Plus, RotateCcw, Search } from "lucide-react";
import { API, buildQueryParams, formatHours, formatInt } from "../../api/client";
import type { GalaxyData } from "../../api/types";
import { playTrack } from "../../audio/playTrack";
import { Cover, Empty, ErrorNote, Loading, Page } from "../../components/ui";
import { useApi } from "../../hooks/useApi";
import { useV4Store } from "../../store/useV4Store";

interface StarNode {
  id: string;
  rank: number;
  orbit: number;
  name: string;
  genre: string;
  year: number;
  plays: number;
  total_ms: number;
  artwork_url: string | null;
  preview_url: string | null;
  sample_song: string | null;
  x: number;
  y: number;
  color: string;
}

const ORBIT_COLORS = ["#f2c14e", "#e8873e", "#5ea8a7", "#8fa27a"];
const ORBIT_LABELS = ["N°1 (Cœur)", "Incontournables (Top 2–7)", "Réguliers (Top 8–19)", "Satellites (Top 20+)"];
const GENRE_PALETTE = ["#e8873e", "#5ea8a7", "#d2553a", "#8fa27a", "#c9a86b", "#b87d95", "#7e99d3", "#d49b54"];

export const GalaxyPage: React.FC = () => {
  const filters = useV4Store((s) => s.filters);
  const openDrawer = useV4Store((s) => s.openDrawer);
  const qs = useMemo(() => buildQueryParams(filters), [filters]);
  const { data, loading, error, reload } = useApi<GalaxyData>(`${API.galaxy}${qs}`);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [selectedFilter, setSelectedFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const panRef = useRef({ x: 0, y: 0, dragging: false, lx: 0, ly: 0 });
  const projectedRef = useRef<Array<{ node: StarNode; sx: number; sy: number; r: number }>>([]);

  const { nodes, edges, useGenres, filterPills, totalMs } = useMemo(() => {
    const rawNodes: any[] = [...(data?.nodes || [])]
      .sort((a, b) => Number(b.total_ms || 0) - Number(a.total_ms || 0))
      .slice(0, 40);
    const rawEdges: Array<{ source: string; target: string; weight: number }> = data?.edges || [];

    const knownGenreCount = rawNodes.filter(
      (n) => n.genre && n.genre !== "Unknown" && n.genre !== "Autre"
    ).length;
    const hasRichGenres = rawNodes.length > 0 && knownGenreCount / rawNodes.length >= 0.4;

    const genreList: string[] = [];
    if (hasRichGenres) {
      for (const n of rawNodes) {
        const g = n.genre && n.genre !== "Unknown" ? n.genre : "Autre";
        if (!genreList.includes(g)) genreList.push(g);
      }
    }

    // Place artists on 4 crisp concentric orbits (zero overlap guaranteed)
    const ring1 = rawNodes.slice(1, 7);
    const ring2 = rawNodes.slice(7, 19);
    const ring3 = rawNodes.slice(19, 40);

    let sumMs = 0;
    const mapped: StarNode[] = rawNodes.map((item, idx) => {
      let orbit = 0;
      let x = 0;
      let y = 0;

      if (idx === 0) {
        orbit = 0;
        x = 0;
        y = 0;
      } else if (idx < 7) {
        orbit = 1;
        const pos = idx - 1;
        const angle = (pos / Math.max(1, ring1.length)) * Math.PI * 2 - Math.PI / 2;
        x = Math.cos(angle) * 0.34;
        y = Math.sin(angle) * 0.34;
      } else if (idx < 19) {
        orbit = 2;
        const pos = idx - 7;
        const angle = (pos / Math.max(1, ring2.length)) * Math.PI * 2 - Math.PI / 2 + 0.22;
        x = Math.cos(angle) * 0.66;
        y = Math.sin(angle) * 0.66;
      } else {
        orbit = 3;
        const pos = idx - 19;
        const angle = (pos / Math.max(1, ring3.length)) * Math.PI * 2 - Math.PI / 2 + 0.11;
        x = Math.cos(angle) * 0.96;
        y = Math.sin(angle) * 0.96;
      }

      const rawG = item.genre && item.genre !== "Unknown" ? item.genre : "Autre";
      const color = hasRichGenres
        ? GENRE_PALETTE[Math.max(0, genreList.indexOf(rawG)) % GENRE_PALETTE.length]
        : ORBIT_COLORS[orbit];

      const ms = Number(item.total_ms || 180_000);
      sumMs += ms;

      return {
        id: item.artist_group_key || item.artist_name || `${idx}`,
        rank: idx + 1,
        orbit,
        name: item.artist_name || "Artiste",
        genre: rawG,
        year: Number(item.avg_year || 2020),
        plays: Number(item.plays || 1),
        total_ms: ms,
        artwork_url: item.artwork_url || null,
        preview_url: item.preview_url || null,
        sample_song: item.sample_song || null,
        x,
        y,
        color,
      };
    });

    const pills = hasRichGenres
      ? genreList.slice(0, 7).map((g, i) => ({
          key: g,
          label: g,
          color: GENRE_PALETTE[i % GENRE_PALETTE.length],
        }))
      : ORBIT_LABELS.map((label, i) => ({
          key: `orbit-${i}`,
          label,
          color: ORBIT_COLORS[i],
        }));

    return {
      nodes: mapped,
      edges: rawEdges,
      useGenres: hasRichGenres,
      filterPills: pills,
      totalMs: Math.max(1, sumMs),
    };
  }, [data]);

  useEffect(() => {
    if (nodes.length > 0 && (!selectedId || !nodes.some((n) => n.id === selectedId))) {
      setSelectedId(nodes[0].id);
    }
  }, [nodes, selectedId]);

  const visibleNodes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return nodes.filter((n) => {
      if (selectedFilter !== "all") {
        if (useGenres && n.genre !== selectedFilter) return false;
        if (!useGenres && `orbit-${n.orbit}` !== selectedFilter) return false;
      }
      if (q && !n.name.toLowerCase().includes(q) && !n.genre.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [nodes, selectedFilter, useGenres, searchQuery]);

  const activeNode = useMemo(
    () => nodes.find((n) => n.id === selectedId) || visibleNodes[0] || null,
    [nodes, selectedId, visibleNodes]
  );

  const neighbors = useMemo(() => {
    if (!activeNode) return [];
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const scores = new Map<string, number>();
    for (const e of edges) {
      if (e.source === activeNode.id && byId.has(e.target)) {
        scores.set(e.target, (scores.get(e.target) || 0) + (e.weight || 1));
      } else if (e.target === activeNode.id && byId.has(e.source)) {
        scores.set(e.source, (scores.get(e.source) || 0) + (e.weight || 1));
      }
    }
    const ranked = Array.from(scores.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => byId.get(id)!)
      .filter(Boolean);

    if (ranked.length >= 5) return ranked.slice(0, 5);
    const seen = new Set([activeNode.id, ...ranked.map((r) => r.id)]);
    const fallback = nodes.filter((n) => !seen.has(n.id));
    return [...ranked, ...fallback].slice(0, 5);
  }, [activeNode, nodes, edges]);

  const drawScene = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth || 760;
    const h = canvas.clientHeight || 540;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = "#100c0a";
    ctx.fillRect(0, 0, w, h);

    const cx = w * 0.5 + panRef.current.x;
    const cy = h * 0.5 + panRef.current.y;
    const scale = Math.min(w, h) * 0.43 * zoom;

    // Draw labeled orbital rings
    ctx.lineWidth = 1;
    for (const ring of [0.34, 0.66, 0.96]) {
      ctx.strokeStyle = "rgba(255,255,255,0.07)";
      ctx.setLineDash([4, 6]);
      ctx.beginPath();
      ctx.arc(cx, cy, ring * scale, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    const maxMs = Math.max(1, ...visibleNodes.map((n) => n.total_ms));
    const projected = visibleNodes.map((node) => {
      const sx = cx + node.x * scale;
      const sy = cy + node.y * scale;
      const norm = Math.sqrt(node.total_ms / maxMs);
      const r = node.rank === 1 ? 18 : Math.max(6, Math.min(15, 6 + norm * 9));
      return { node, sx, sy, r };
    });
    projectedRef.current = projected;
    const projById = new Map(projected.map((p) => [p.node.id, p]));

    // Draw co-listening affinity arcs for hovered/selected artist
    const focusId = hoveredId || activeNode?.id || null;
    if (focusId && projById.has(focusId)) {
      const origin = projById.get(focusId)!;
      ctx.lineWidth = 1.6;
      for (const e of edges) {
        const otherId = e.source === focusId ? e.target : e.target === focusId ? e.source : null;
        if (!otherId || !projById.has(otherId)) continue;
        const target = projById.get(otherId)!;
        ctx.strokeStyle = "rgba(242, 193, 78, 0.45)";
        ctx.beginPath();
        ctx.moveTo(origin.sx, origin.sy);
        ctx.lineTo(target.sx, target.sy);
        ctx.stroke();
      }
    }

    // Draw nodes
    for (const p of projected) {
      const isSelected = p.node.id === activeNode?.id;
      const isHovered = p.node.id === hoveredId;

      if (isSelected || isHovered || p.node.rank === 1) {
        ctx.beginPath();
        ctx.arc(p.sx, p.sy, p.r + 7, 0, Math.PI * 2);
        ctx.fillStyle = isSelected ? "rgba(242, 193, 78, 0.28)" : "rgba(232, 135, 62, 0.16)";
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(p.sx, p.sy, p.r, 0, Math.PI * 2);
      ctx.fillStyle = p.node.color;
      ctx.fill();
      ctx.lineWidth = isSelected ? 2.5 : 1.2;
      ctx.strokeStyle = isSelected ? "#fff" : "rgba(0,0,0,0.6)";
      ctx.stroke();

      // Rank number inside top 7 stars
      if (p.node.rank <= 7) {
        ctx.font = "700 9px ui-monospace, monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#1a0f07";
        ctx.fillText(String(p.node.rank), p.sx, p.sy + 0.5);
      }
    }

    // Draw clean non-overlapping pill labels for Top 7 + hovered + selected
    ctx.font = "600 11px ui-sans-serif, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const labeled = new Set<string>(projected.filter((p) => p.node.rank <= 7).map((p) => p.node.id));
    if (activeNode) labeled.add(activeNode.id);
    if (hoveredId) labeled.add(hoveredId);

    for (const p of projected) {
      if (!labeled.has(p.node.id)) continue;
      const label = p.node.name.length > 18 ? `${p.node.name.slice(0, 17)}…` : p.node.name;
      const tw = ctx.measureText(label).width;
      const ly = p.sy - p.r - 13;
      const isSel = p.node.id === activeNode?.id;
      ctx.fillStyle = isSel ? "rgba(242, 193, 78, 0.96)" : "rgba(18, 14, 11, 0.88)";
      ctx.beginPath();
      ctx.roundRect(p.sx - tw / 2 - 6, ly - 8, tw + 12, 16, 4);
      ctx.fill();
      ctx.fillStyle = isSel ? "#1a0f07" : "#f5efe6";
      ctx.fillText(label, p.sx, ly);
    }
  }, [visibleNodes, edges, hoveredId, activeNode, zoom]);

  useEffect(() => {
    drawScene();
  }, [drawScene]);

  useEffect(() => {
    const onResize = () => drawScene();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [drawScene]);

  const hitTest = (clientX: number, clientY: number): StarNode | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    for (let i = projectedRef.current.length - 1; i >= 0; i--) {
      const p = projectedRef.current[i];
      const dx = x - p.sx;
      const dy = y - p.sy;
      if (dx * dx + dy * dy <= (p.r + 6) * (p.r + 6)) return p.node;
    }
    return null;
  };

  if (loading && !data) {
    return (
      <Page title="Constellation sonore" kicker="CARTE ORBITALE V5">
        <Loading rows={6} />
      </Page>
    );
  }
  if (error && !data) {
    return (
      <Page title="Constellation sonore" kicker="CARTE ORBITALE V5">
        <ErrorNote message={error} onRetry={reload} />
      </Page>
    );
  }
  if (!nodes.length) {
    return (
      <Page title="Constellation sonore" kicker="CARTE ORBITALE V5">
        <Empty>Aucun artiste disponible pour tracer la galaxie.</Empty>
      </Page>
    );
  }

  return (
    <Page
      title="Constellation sonore"
      kicker="CARTE ORBITALE DES ARTISTES V5"
      intro="Ton N°1 au centre, tes incontournables sur l'orbite intérieure, tes réguliers au milieu et tes satellites à l'extérieur. Clique sur une étoile pour révéler ses liens de co-écoute."
    >
      {/* Top Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="relative flex-1 min-w-[200px] max-w-xs">
          <Search className="w-3.5 h-3.5 text-ink-3 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            data-testid="galaxy-search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Chercher un artiste…"
            className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-bg-2 border border-line-2 text-xs text-ink focus:outline-none focus:border-amber"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5" data-testid="galaxy-genre-filter">
          <button
            type="button"
            onClick={() => setSelectedFilter("all")}
            className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors ${
              selectedFilter === "all"
                ? "bg-amber text-[#1a0f07] border-amber font-semibold"
                : "bg-bg-2 border-line-2 text-ink-2 hover:text-ink"
            }`}
          >
            Tous ({nodes.length})
          </button>
          {filterPills.map((pill) => (
            <button
              key={pill.key}
              type="button"
              onClick={() => setSelectedFilter(selectedFilter === pill.key ? "all" : pill.key)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors ${
                selectedFilter === pill.key
                  ? "bg-white/15 border-amber text-ink"
                  : "bg-bg-2 border-line-2 text-ink-2 hover:text-ink"
              }`}
            >
              <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: pill.color }} />
              {pill.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="galaxy-zoom-in"
            onClick={() => setZoom((z) => Math.min(2.4, +(z + 0.25).toFixed(2)))}
            title="Zoomer"
            className="p-1.5 rounded-lg bg-bg-2 border border-line-2 text-ink-2 hover:text-ink"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            data-testid="galaxy-zoom-out"
            onClick={() => setZoom((z) => Math.max(0.6, +(z - 0.25).toFixed(2)))}
            title="Dézoomer"
            className="p-1.5 rounded-lg bg-bg-2 border border-line-2 text-ink-2 hover:text-ink"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            data-testid="galaxy-reset"
            onClick={() => {
              setZoom(1);
              panRef.current.x = 0;
              panRef.current.y = 0;
              setSelectedFilter("all");
              setSearchQuery("");
              drawScene();
            }}
            title="Recentrer"
            className="p-1.5 rounded-lg bg-bg-2 border border-line-2 text-ink-2 hover:text-ink"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Main Split */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 relative rounded-2xl overflow-hidden border border-line-2 bg-[#100c0a] h-[460px] sm:h-[540px]">
          <canvas
            ref={canvasRef}
            data-testid="galaxy-canvas"
            className="w-full h-full cursor-grab active:cursor-grabbing block"
            onPointerDown={(e) => {
              panRef.current.dragging = true;
              panRef.current.lx = e.clientX;
              panRef.current.ly = e.clientY;
            }}
            onPointerMove={(e) => {
              if (panRef.current.dragging) {
                panRef.current.x += e.clientX - panRef.current.lx;
                panRef.current.y += e.clientY - panRef.current.ly;
                panRef.current.lx = e.clientX;
                panRef.current.ly = e.clientY;
                drawScene();
                return;
              }
              const hit = hitTest(e.clientX, e.clientY);
              setHoveredId(hit ? hit.id : null);
            }}
            onPointerUp={(e) => {
              const wasDragging = Math.abs(e.clientX - panRef.current.lx) > 3;
              panRef.current.dragging = false;
              if (!wasDragging) {
                const hit = hitTest(e.clientX, e.clientY);
                if (hit) setSelectedId(hit.id);
              }
            }}
            onPointerLeave={() => {
              panRef.current.dragging = false;
              setHoveredId(null);
            }}
          />
          <div className="absolute bottom-3 left-3 px-2.5 py-1 rounded-md bg-black/75 border border-white/10 text-[11px] text-ink-3 pointer-events-none">
            <Compass className="w-3 h-3 inline mr-1 text-amber" />
            Centre = N°1 · Orbites = Top 2–7, Top 8–19, Top 20+ · Cliquer une étoile pour ses co-écoutes
          </div>
        </div>

        {/* Side Inspector */}
        <aside
          data-testid="galaxy-inspector"
          className="rounded-2xl bg-bg-2 border border-line-2 p-5 flex flex-col justify-between gap-4"
        >
          {activeNode ? (
            <div className="space-y-4">
              <div className="flex items-center gap-3.5">
                <Cover url={activeNode.artwork_url} alt={activeNode.name} size={64} />
                <div className="min-w-0">
                  <span
                    className="inline-block px-2 py-0.5 rounded-full text-[10px] font-mono uppercase mb-1"
                    style={{ backgroundColor: `${activeNode.color}25`, color: activeNode.color }}
                  >
                    #{activeNode.rank} · {useGenres ? activeNode.genre : ORBIT_LABELS[activeNode.orbit]}
                  </span>
                  <h3 className="text-lg font-bold text-ink truncate">{activeNode.name}</h3>
                  <p className="text-xs text-ink-3 font-mono">
                    {formatHours(activeNode.total_ms)} · {formatInt(activeNode.plays)} écoutes (
                    {Math.round((activeNode.total_ms / totalMs) * 100)} %)
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {activeNode.sample_song && (
                  <button
                    type="button"
                    onClick={() =>
                      playTrack({
                        song_name: activeNode.sample_song!,
                        artist_name: activeNode.name,
                        album_name: "",
                        artwork_url: activeNode.artwork_url,
                        preview_url: activeNode.preview_url,
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber text-[#1a0f07] text-xs font-semibold hover:opacity-90"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Écouter
                  </button>
                )}
                <button
                  type="button"
                  data-testid="galaxy-open-drawer"
                  onClick={() => openDrawer({ type: "artist", key: activeNode.id })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-bg-3 border border-line-2 text-xs text-ink hover:border-amber/60"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Fiche complète
                </button>
              </div>

              <div className="pt-2 border-t border-line-2">
                <h4 className="text-[11px] font-mono uppercase tracking-wider text-ink-3 mb-2">
                  Écoutés dans les mêmes sessions
                </h4>
                <div className="space-y-1.5">
                  {neighbors.map((nb) => (
                    <button
                      key={nb.id}
                      type="button"
                      onClick={() => setSelectedId(nb.id)}
                      className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-bg-3/70 hover:bg-bg-3 border border-transparent hover:border-amber/40 text-left transition-colors"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: nb.color }}
                        />
                        <span className="text-xs font-medium text-ink truncate">
                          #{nb.rank} {nb.name}
                        </span>
                      </span>
                      <span className="text-[11px] font-mono text-ink-3 shrink-0">
                        {formatHours(nb.total_ms)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <Empty>Sélectionne un artiste dans la galaxie.</Empty>
          )}
        </aside>
      </div>
    </Page>
  );
};
