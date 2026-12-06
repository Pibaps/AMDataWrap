/**
 * AtlasPage — Geographic Origins of Artists (MusicBrainz + Wikidata Seed).
 * Endpoint: GET /api/v3/analytics/atlas
 * Renders a self-contained SVG Equirectangular World Dot & Arc Map (zero external tile dependencies).
 */

import React, { useEffect, useMemo, useRef, useState } from "react";
import { geoNaturalEarth1, geoPath } from "d3-geo";
import { feature } from "topojson-client";
import worldAtlas from "world-atlas/countries-110m.json";
import { API, buildQueryParams, formatHoursNum, formatInt } from "../../api/client";
import type { AtlasData } from "../../api/types";
import { BarList, Cover, Empty, ErrorNote, Loading, Page, Section, Stat } from "../../components/ui";
import { invalidateApiCache, useApi } from "../../hooks/useApi";
import { useT } from "../../i18n";
import { useV4Store } from "../../store/useV4Store";

const MAP_W = 920;
const MAP_H = 440;

// Real Natural Earth 110m projection (excludes Antarctica for a clean, balanced framing)
const projection = geoNaturalEarth1()
  .scale(172)
  .translate([MAP_W / 2, MAP_H / 2 + 24]);

const pathGenerator = geoPath(projection);

// Precompute country features once at module load
const WORLD_COUNTRIES: Array<{ id: string; name: string; d: string }> = (() => {
  const fc = feature(
    worldAtlas as any,
    (worldAtlas as any).objects.countries
  ) as any;
  return (fc.features || [])
    .filter((f: any) => String(f.id) !== "010") // drop Antarctica
    .map((f: any) => ({
      id: String(f.id || ""),
      name: String(f.properties?.name || ""),
      d: pathGenerator(f) || "",
    }))
    .filter((c: any) => Boolean(c.d));
})();

// ISO numeric (world-atlas) -> ISO alpha-2 mapping for choropleth highlighting
const NUM_TO_ISO2: Record<string, string> = {
  "840": "US", "250": "FR", "826": "GB", "036": "AU", "380": "IT", "124": "CA",
  "752": "SE", "276": "DE", "056": "BE", "724": "ES", "392": "JP", "410": "KR",
  "076": "BR", "484": "MX", "528": "NL", "756": "CH", "372": "IE", "578": "NO",
  "208": "DK", "246": "FI", "616": "PL", "620": "PT", "040": "AT", "554": "NZ",
  "032": "AR", "170": "CO", "630": "PR", "388": "JM", "566": "NG", "710": "ZA",
  "356": "IN", "156": "CN", "643": "RU", "792": "TR", "300": "GR", "352": "IS",
  "504": "MA", "012": "DZ", "788": "TN", "152": "CL", "604": "PE", "862": "VE",
};

function projectLngLat(lng: number, lat: number): [number, number] {
  const p = projection([lng, lat]);
  return p ? [p[0], p[1]] : [MAP_W / 2, MAP_H / 2];
}

interface MapCluster {
  id: string;
  x: number;
  y: number;
  label: string;
  country_iso: string;
  country_name: string;
  plays: number;
  artists: any[];
}

function clusterNodes(nodes: any[], zoom = 1): MapCluster[] {
  const clusters: MapCluster[] = [];
  // Dynamic cluster radius: tightens as you zoom in so cities/artists separate cleanly
  const sameCountryRadius = zoom >= 3.2 ? 6 / zoom : 36 / zoom;
  const anyRadius = 14 / zoom;

  for (const n of nodes) {
    const [nx, ny] = projectLngLat(Number(n.lng || 0), Number(n.lat || 0));
    let target = clusters.find(
      (c) =>
        (c.country_iso && c.country_iso === n.country_iso && Math.hypot(c.x - nx, c.y - ny) < sameCountryRadius) ||
        Math.hypot(c.x - nx, c.y - ny) < anyRadius
    );
    if (!target) {
      target = {
        id: n.artist_key || `${nx.toFixed(1)}_${ny.toFixed(1)}`,
        x: nx,
        y: ny,
        label: n.country_name || n.city || n.artist_name,
        country_iso: n.country_iso || "",
        country_name: n.country_name || "",
        plays: 0,
        artists: [],
      };
      clusters.push(target);
    }
    target.artists.push(n);
    target.plays += Number(n.plays || 0);
  }
  clusters.sort((a, b) => b.plays - a.plays);
  for (const c of clusters) {
    c.artists.sort((a, b) => Number(b.plays || 0) - Number(a.plays || 0));
    const lead = c.artists[0];
    if (c.artists.length === 1) {
      c.label = lead.artist_name;
    } else {
      const uniqueCities = new Set(c.artists.map((a) => (a.city || "").trim()).filter(Boolean));
      const place = uniqueCities.size === 1 ? [...uniqueCities][0] : c.country_name || lead.city || lead.artist_name;
      c.label = `${place} (${c.artists.length})`;
    }
  }
  return clusters;
}

export const AtlasPage: React.FC = () => {
  const { t } = useT();
  const filters = useV4Store((s) => s.filters);
  const setActiveTab = useV4Store((s) => s.setActiveTab);
  const qs = useMemo(() => buildQueryParams(filters), [filters]);
  const { data, loading, error, reload } = useApi<AtlasData>(`${API.atlas}${qs}`);
  const [selectedCountry, setSelectedCountry] = useState<string>("all");
  const [hoveredClusterId, setHoveredClusterId] = useState<string | null>(null);
  const [geoLoading, setGeoLoading] = useState(false);

  // Interactive Zoom & Pan state (viewBox transform in SVG coordinates)
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [dragStart, setDragStart] = useState<{ mx: number; my: number; px: number; py: number } | null>(null);

  const clampPan = (px: number, py: number, z: number) => {
    const maxX = (MAP_W * (z - 1)) / (2 * z);
    const maxY = (MAP_H * (z - 1)) / (2 * z);
    return {
      x: Math.max(-maxX, Math.min(maxX, px)),
      y: Math.max(-maxY, Math.min(maxY, py)),
    };
  };

  // Non-passive native wheel listener so mouse-wheel zoom never scrolls the page
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const factor = e.deltaY < 0 ? 1.25 : 0.8;
      setZoom((prev) => {
        const nextZ = Math.max(1, Math.min(7, Number((prev * factor).toFixed(2))));
        setPan((p) => (nextZ <= 1.01 ? { x: 0, y: 0 } : clampPan(p.x, p.y, nextZ)));
        return nextZ;
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [data]);

  const applyZoom = (nextZoom: number, focusX = MAP_W / 2, focusY = MAP_H / 2) => {
    const z = Math.max(1, Math.min(7, Number(nextZoom.toFixed(2))));
    if (z <= 1.01) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
      return;
    }
    const targetPanX = MAP_W / 2 - focusX;
    const targetPanY = MAP_H / 2 - focusY;
    setZoom(z);
    setPan(clampPan(targetPanX, targetPanY, z));
  };

  if (loading && !data) {
    return (
      <Page title="Atlas mondial" kicker="CARTOGRAPHIE MUSICBRAINZ & WIKIDATA">
        <Loading rows={8} />
      </Page>
    );
  }
  if (error && !data) {
    return (
      <Page title="Atlas mondial" kicker="CARTOGRAPHIE MUSICBRAINZ & WIKIDATA">
        <ErrorNote message={error} onRetry={reload} />
      </Page>
    );
  }
  if (!data) {
    return (
      <Page title="Atlas mondial" kicker="CARTOGRAPHIE MUSICBRAINZ & WIKIDATA">
        <Empty>Aucune donnée géographique disponible.</Empty>
      </Page>
    );
  }

  const nodes: any[] = data.nodes || [];
  const countries: any[] = data.countries || [];

  if (nodes.length === 0 && countries.length === 0) {
    return (
      <Page
        title="Atlas mondial des origines"
        kicker="PROVENANCE GÉOGRAPHIQUE DES ARTISTES"
        intro="Projection géographique des villes et pays d'origine de tes artistes les plus écoutés."
      >
        <div className="rounded-2xl bg-bg-2 border border-line-2 p-8 text-center space-y-4 max-w-xl mx-auto my-6">
          <p className="text-base font-semibold text-ink">
            Aucun artiste géolocalisé pour cet export
          </p>
          <p className="text-xs text-ink-2 leading-relaxed">
            Les exports RGPD (Apple Music, Spotify, YouTube Music) n'incluent pas le pays d'origine des artistes.
            Lance l'enrichissement dans le Hub pour résoudre les origines via MusicBrainz / Wikidata, ou explore directement tes classements.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
            <button
              type="button"
              disabled={geoLoading}
              onClick={async () => {
                setGeoLoading(true);
                try {
                  await fetch("/api/v3/analytics/atlas/enrich", { method: "POST" });
                  invalidateApiCache();
                  reload();
                } finally {
                  setGeoLoading(false);
                }
              }}
              className="px-4 py-2 rounded-lg bg-amber text-[#1a0f07] text-xs font-semibold hover:opacity-90 disabled:opacity-50"
            >
              {geoLoading ? "Géolocalisation MusicBrainz en cours…" : "Géolocaliser mes artistes"}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("hub")}
              className="px-4 py-2 rounded-lg bg-bg-3 border border-line-2 text-xs text-ink hover:border-amber/60"
            >
              Ouvrir le Hub
            </button>
          </div>
        </div>
      </Page>
    );
  }
  const home = data.home || { label: "France", lat: 48.8566, lng: 2.3522 };
  const [hx, hy] = projectLngLat(home.lng, home.lat);

  const filteredNodes =
    selectedCountry === "all" ? nodes : nodes.filter((n) => n.country_iso === selectedCountry);

  const clusters = clusterNodes(filteredNodes, zoom);
  const maxClusterPlays = Math.max(1, ...clusters.map((c) => c.plays));
  const hoveredCluster = clusters.find((c) => c.id === hoveredClusterId) || null;
  const invScale = 1 / Math.pow(zoom, 0.72);
  const invFont = 1 / Math.pow(zoom, 0.78);

  // Country plays map for choropleth shading
  const countryPlaysByIso = new Map<string, number>();
  for (const c of countries) {
    if (c.country_iso) countryPlaysByIso.set(String(c.country_iso).toUpperCase(), Number(c.plays || 0));
  }
  const maxCountryPlays = Math.max(1, ...countryPlaysByIso.values());

  // Greedy non-overlapping label placement (avoids both other labels AND beacon circles)
  const placedLabels: Array<{ x: number; y: number; w: number; h: number }> = [];
  const beaconBoxes = clusters.map((c) => {
    const r = (3.6 + Math.sqrt(c.plays / maxClusterPlays) * 7.2) * invScale + 2.5 * invScale;
    return { x: c.x - r, y: c.y - r, w: r * 2, h: r * 2 };
  });
  const labelPositions = new Map<string, { lx: number; ly: number; anchor: "start" | "end" }>();
  for (const c of clusters.slice(0, zoom >= 2 ? 22 : 10)) {
    const r = (3.6 + Math.sqrt(c.plays / maxClusterPlays) * 7.2) * invScale;
    const estW = (c.label.length * 6.3 + 12) * invFont;
    const estH = 18 * invFont;
    const pad = 6 * invScale;
    const candidates: Array<{ lx: number; ly: number; bx: number; by: number; anchor: "start" | "end" }> = [
      { lx: c.x + r + pad, ly: c.y + 3.5 * invFont, bx: c.x + r + pad - 2, by: c.y - 8 * invFont, anchor: "start" },
      { lx: c.x - r - pad, ly: c.y + 3.5 * invFont, bx: c.x - r - pad + 2 - estW, by: c.y - 8 * invFont, anchor: "end" },
      { lx: c.x + r + pad, ly: c.y - r - 4 * invFont, bx: c.x + r + pad - 2, by: c.y - r - 16 * invFont, anchor: "start" },
      { lx: c.x - r - pad, ly: c.y - r - 4 * invFont, bx: c.x - r - pad + 2 - estW, by: c.y - r - 16 * invFont, anchor: "end" },
      { lx: c.x + r + pad, ly: c.y + r + 12 * invFont, bx: c.x + r + pad - 2, by: c.y + r + 1 * invFont, anchor: "start" },
      { lx: c.x - r - pad, ly: c.y + r + 12 * invFont, bx: c.x - r - pad + 2 - estW, by: c.y + r + 1 * invFont, anchor: "end" },
    ];
    for (const cand of candidates) {
      if (cand.bx < 4 || cand.bx + estW > MAP_W - 4 || cand.by < 4 || cand.by + estH > MAP_H - 4) continue;
      const overlapsLabel = placedLabels.some(
        (p) =>
          cand.bx < p.x + p.w + 3 * invFont &&
          cand.bx + estW + 3 * invFont > p.x &&
          cand.by < p.y + p.h + 2 * invFont &&
          cand.by + estH + 2 * invFont > p.y
      );
      const overlapsDot = beaconBoxes.some(
        (b) =>
          cand.bx < b.x + b.w &&
          cand.bx + estW > b.x &&
          cand.by < b.y + b.h &&
          cand.by + estH > b.y
      );
      if (!overlapsLabel && !overlapsDot) {
        placedLabels.push({ x: cand.bx, y: cand.by, w: estW, h: estH });
        labelPositions.set(c.id, { lx: cand.lx, ly: cand.ly, anchor: cand.anchor });
        break;
      }
    }
  }

  return (
    <Page
      title="Atlas mondial des origines"
      kicker="PROVENANCE GÉOGRAPHIQUE DES ARTISTES"
      intro="Projection géographique des villes et pays d'origine de tes artistes les plus écoutés, résolus via MusicBrainz et Wikidata."
    >
      {/* Top KPIs */}
      <div className="panel p-6 mb-6 grid grid-cols-2 sm:grid-cols-4 gap-6">
        <Stat label="Artistes géolocalisés" value={formatInt(data.mapped_count || nodes.length)} accent />
        <Stat label="Pays représentés" value={formatInt(countries.length)} />
        <Stat
          label="Pays #1"
          value={countries[0]?.country_name || "—"}
          sub={countries[0] ? `${formatInt(countries[0].plays)} écoutes · ${countries[0].artists} artistes` : undefined}
        />
        <Stat
          label="Ville d'ancrage #1"
          value={nodes[0]?.city || nodes[0]?.country_name || "—"}
          sub={nodes[0] ? `${nodes[0].artist_name} (${formatInt(nodes[0].plays)}×)` : undefined}
        />
      </div>

      {/* SVG World Map */}
      <Section
        className="mb-6"
        kicker="PROJECTION NATURAL EARTH"
        title="Foyers musicaux & arcs d'écoute"
        aside={
          <div className="flex flex-wrap gap-1">
            <button
              className="chip"
              data-active={selectedCountry === "all"}
              onClick={() => {
                setSelectedCountry("all");
                applyZoom(1);
              }}
            >
              Monde ({nodes.length})
            </button>
            {countries.slice(0, 6).map((c) => (
              <button
                key={c.country_iso}
                className="chip"
                data-active={selectedCountry === c.country_iso}
                onClick={() => {
                  setSelectedCountry(c.country_iso);
                  const cNodes = nodes.filter((n) => n.country_iso === c.country_iso);
                  if (cNodes.length > 0) {
                    const [cx, cy] = projectLngLat(Number(cNodes[0].lng || 0), Number(cNodes[0].lat || 0));
                    applyZoom(3.2, cx, cy);
                  }
                }}
              >
                {c.country_iso} ({c.artists})
              </button>
            ))}
          </div>
        }
      >
        <div className="relative w-full overflow-hidden rounded-xl border border-line bg-[#0b0907]">
          {/* Zoom & Pan Controls */}
          <div className="absolute top-3 right-3 z-10 flex items-center gap-1 rounded-lg border border-line-2 bg-[#120e0b]/90 backdrop-blur-md p-1 shadow-lg">
            <button
              type="button"
              title="Zoom avant"
              onClick={() => {
                const z = Math.min(7, Number((zoom * 1.45).toFixed(2)));
                setZoom(z);
                setPan((p) => clampPan(p.x, p.y, z));
              }}
              className="w-7 h-7 rounded bg-bg-3 hover:bg-bg-2 text-ink text-sm font-semibold flex items-center justify-center"
            >
              +
            </button>
            <button
              type="button"
              title="Zoom arrière"
              onClick={() => {
                const z = Math.max(1, Number((zoom / 1.45).toFixed(2)));
                setZoom(z);
                setPan((p) => (z <= 1.01 ? { x: 0, y: 0 } : clampPan(p.x, p.y, z)));
              }}
              className="w-7 h-7 rounded bg-bg-3 hover:bg-bg-2 text-ink text-sm font-semibold flex items-center justify-center"
            >
              −
            </button>
            {zoom > 1.05 && (
              <button
                type="button"
                title="Réinitialiser la vue"
                onClick={() => applyZoom(1)}
                className="px-2 h-7 rounded bg-bg-3 hover:bg-bg-2 text-[11px] font-mono text-amber flex items-center justify-center"
              >
                {zoom.toFixed(1)}× ↺
              </button>
            )}
          </div>

          <svg
            ref={svgRef}
            viewBox={`${MAP_W / 2 - MAP_W / (2 * zoom) - pan.x} ${MAP_H / 2 - MAP_H / (2 * zoom) - pan.y} ${
              MAP_W / zoom
            } ${MAP_H / zoom}`}
            className={`w-full h-auto select-none ${dragStart ? "cursor-grabbing" : zoom > 1 ? "cursor-grab" : "cursor-default"}`}
            onMouseLeave={() => {
              setHoveredClusterId(null);
              setDragStart(null);
            }}
            onMouseDown={(e) => {
              if (zoom <= 1) return;
              setDragStart({ mx: e.clientX, my: e.clientY, px: pan.x, py: pan.y });
            }}
            onMouseMove={(e) => {
              if (!dragStart) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const dx = ((e.clientX - dragStart.mx) / rect.width) * (MAP_W / zoom);
              const dy = ((e.clientY - dragStart.my) / rect.height) * (MAP_H / zoom);
              setPan(clampPan(dragStart.px + dx, dragStart.py + dy, zoom));
            }}
            onMouseUp={() => setDragStart(null)}
          >
            <defs>
              <radialGradient id="atlas-beacon-glow" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#e8873e" stopOpacity="0.6" />
                <stop offset="100%" stopColor="#e8873e" stopOpacity="0" />
              </radialGradient>
              <linearGradient id="atlas-arc-grad" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#e8873e" stopOpacity="0.7" />
                <stop offset="100%" stopColor="#f5c08a" stopOpacity="0.28" />
              </linearGradient>
            </defs>

            {/* Real Natural Earth 110m Country Borders + Choropleth Shading */}
            <g>
              {WORLD_COUNTRIES.map((country) => {
                const iso2 = NUM_TO_ISO2[country.id] || "";
                const cPlays = iso2 ? countryPlaysByIso.get(iso2) || 0 : 0;
                const intensity = cPlays > 0 ? Math.min(1, 0.25 + Math.sqrt(cPlays / maxCountryPlays) * 0.75) : 0;
                const isSelected = selectedCountry !== "all" && iso2 === selectedCountry;
                const fill =
                  intensity > 0
                    ? `rgba(232, 135, 62, ${(isSelected ? 0.42 : 0.14 + intensity * 0.22).toFixed(2)})`
                    : "#171310";
                const stroke =
                  isSelected
                    ? "rgba(243, 163, 92, 0.75)"
                    : intensity > 0
                    ? "rgba(232, 135, 62, 0.35)"
                    : "rgba(255, 255, 255, 0.08)";
                return (
                  <path
                    key={country.id}
                    d={country.d}
                    fill={fill}
                    stroke={stroke}
                    strokeWidth={isSelected ? 1.1 : 0.65}
                    strokeLinejoin="round"
                  />
                );
              })}
            </g>

            {/* Curved arcs from Cluster hub to Home listener */}
            {clusters.map((c) => {
              const dist = Math.hypot(c.x - hx, c.y - hy);
              if (dist < 10) return null;
              const cx = (c.x + hx) / 2;
              const cy = Math.min(c.y, hy) - dist * 0.2;
              const isHot = hoveredClusterId === c.id;
              return (
                <path
                  key={`arc-${c.id}`}
                  d={`M${c.x.toFixed(1)},${c.y.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${hx.toFixed(
                    1
                  )},${hy.toFixed(1)}`}
                  fill="none"
                  stroke={isHot ? "#f3a35c" : "url(#atlas-arc-grad)"}
                  strokeOpacity={hoveredClusterId && !isHot ? 0.14 : isHot ? 0.95 : 0.45}
                  strokeWidth={(isHot ? 2.2 : 1.2) * invScale}
                />
              );
            })}

            {/* Home marker */}
            <circle cx={hx} cy={hy} r={7.5 * invScale} fill="none" stroke="#f5efe6" strokeOpacity={0.25} strokeWidth={0.9 * invScale} />
            <circle cx={hx} cy={hy} r={3 * invScale} fill="#f5efe6" stroke="#0c0a08" strokeWidth={1 * invScale} />

            {/* Clustered Artist Hubs */}
            {clusters.map((c) => {
              const r = (3.6 + Math.sqrt(c.plays / maxClusterPlays) * 7.2) * invScale;
              const isHot = hoveredClusterId === c.id;
              const lbl = labelPositions.get(c.id);
              return (
                <g
                  key={c.id}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredClusterId(c.id)}
                  onDoubleClick={() => applyZoom(Math.min(7, zoom * 2), c.x, c.y)}
                >
                  <circle cx={c.x} cy={c.y} r={r * 2.0} fill="url(#atlas-beacon-glow)" />
                  <circle
                    cx={c.x}
                    cy={c.y}
                    r={isHot ? r * 1.18 : r}
                    fill={isHot ? "#f3a35c" : "rgba(232, 135, 62, 0.88)"}
                    stroke="#0c0a08"
                    strokeWidth={1.2 * invScale}
                  />
                  {lbl && (
                    <text
                      x={lbl.lx}
                      y={lbl.ly}
                      textAnchor={lbl.anchor}
                      fontSize={10.5 * invFont}
                      className="font-medium select-none pointer-events-none"
                      fill={isHot ? "#ffffff" : "#efe6d8"}
                      style={{
                        paintOrder: "stroke",
                        stroke: "#0c0a08",
                        strokeWidth: 3.2 * invFont,
                        strokeLinejoin: "round",
                      }}
                    >
                      {c.label}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>

          {/* Floating Hover Inspector Card */}
          {hoveredCluster && (
            <div className="absolute bottom-3 left-3 max-w-xs rounded-xl border border-amber/35 bg-[#120e0b]/95 backdrop-blur-md px-3.5 py-2.5 shadow-xl pointer-events-none">
              <div className="flex items-center justify-between gap-4 mb-1">
                <span className="text-xs font-semibold text-ink">
                  {hoveredCluster.artists[0]?.city
                    ? `${hoveredCluster.artists[0].city}, ${hoveredCluster.country_name}`
                    : hoveredCluster.country_name}
                </span>
                <span className="text-[11px] font-mono text-amber">
                  {formatInt(hoveredCluster.plays)} écoutes
                </span>
              </div>
              <div className="space-y-0.5">
                {hoveredCluster.artists.slice(0, 5).map((a: any) => (
                  <div key={a.artist_key} className="flex items-center justify-between gap-3 text-[11px] text-ink-2">
                    <span className="truncate">{a.artist_name}</span>
                    <span className="font-mono text-ink-3 shrink-0">{formatInt(a.plays)}×</span>
                  </div>
                ))}
                {hoveredCluster.artists.length > 5 && (
                  <p className="text-[10px] text-ink-3 pt-0.5">
                    +{hoveredCluster.artists.length - 5} autres artistes
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      </Section>

      {/* Countries BarList + Detailed Geotagged Artists Table */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Section className="lg:col-span-5" kicker="PAR NATION" title="Pays les plus écoutés">
          {countries.length > 0 ? (
            <BarList
              items={countries.map((c: any) => ({
                key: c.country_iso,
                label: (
                  <span>
                    <span className="num text-ink-3 mr-2">{c.country_iso}</span>
                    <strong className="font-medium text-ink">{c.country_name}</strong>
                  </span>
                ),
                value: Number(c.plays || 0),
                display: `${formatInt(c.plays)} écoutes · ${formatHoursNum(c.hours)}`,
                sub: `${c.artists} artistes`,
              }))}
            />
          ) : (
            <Empty>Aucun pays.</Empty>
          )}
        </Section>

        <Section
          className="lg:col-span-7"
          kicker="VILLES & SCÈNES LOCALES"
          title="Artistes localisés"
        >
          <div className="divide-y divide-line max-h-[420px] overflow-y-auto pr-1">
            {filteredNodes.map((n: any) => (
              <div key={n.artist_key} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-3 min-w-0">
                  <Cover url={n.artwork_url} alt={n.artist_name} size={34} />
                  <div className="min-w-0">
                    <p className="font-medium text-ink truncate">{n.artist_name}</p>
                    <p className="text-ink-3 truncate">
                      {n.city ? `${n.city}, ` : ""}
                      {n.country_name} · {n.genre}
                    </p>
                  </div>
                </div>
                <div className="text-right num shrink-0">
                  <p className="text-ink">{formatInt(n.plays)}×</p>
                  <p className="text-ink-3 text-[11px]">{formatHoursNum(n.hours)}</p>
                </div>
              </div>
            ))}
          </div>
        </Section>
      </div>
    </Page>
  );
};
