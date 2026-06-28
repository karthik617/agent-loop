"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { MapContainer, TileLayer, Polyline, CircleMarker, Marker, Tooltip, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

/** Ease each bot's marker smoothly toward its latest reported position, so the cast
 *  *glides* across the map between ticks instead of teleporting. A fish tank is calm
 *  because the fish move smoothly — this is the only ambient motion that earns its
 *  keep (Phase 20). Honours prefers-reduced-motion by snapping instantly. */
function useGlide(targets: BotMarker[], reduceMotion = false): BotMarker[] {
  const [disp, setDisp] = useState<BotMarker[]>(targets);
  // last drawn position per bot, preserved across effect runs so a mid-glide target
  // change keeps easing from where the marker currently is (no snap).
  const posRef = useRef<Map<string, { lat: number; lon: number }>>(new Map());

  useEffect(() => {
    const reduce =
      reduceMotion ||
      (typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
    let raf = 0;
    const step = () => {
      let moving = false;
      const next = targets.map((t) => {
        const cur = posRef.current.get(t.botId) ?? { lat: t.lat, lon: t.lon };
        let lat = t.lat;
        let lon = t.lon;
        if (!reduce) {
          const k = 0.14; // easing — reaches the target in ~0.5s, smoothly
          lat = cur.lat + (t.lat - cur.lat) * k;
          lon = cur.lon + (t.lon - cur.lon) * k;
          if (Math.abs(t.lat - lat) > 1e-5 || Math.abs(t.lon - lon) > 1e-5) moving = true;
          else {
            lat = t.lat;
            lon = t.lon;
          }
        }
        posRef.current.set(t.botId, { lat, lon });
        return { ...t, lat, lon };
      });
      const ids = new Set(targets.map((t) => t.botId));
      for (const id of [...posRef.current.keys()]) if (!ids.has(id)) posRef.current.delete(id);
      setDisp(next);
      raf = moving ? requestAnimationFrame(step) : 0;
    };
    raf = requestAnimationFrame(step);
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
  }, [targets, reduceMotion]);

  return disp;
}

/** The map's camera — a single source of truth. When a character is focused it
 *  zooms in to them (and follows if they move); otherwise it frames the whole
 *  cast. Keyed on a signature so it only moves when the framing should change,
 *  not on every position tick. */
function CameraController({ bots, focusBotId }: { bots: BotMarker[]; focusBotId: string | null }) {
  const map = useMap();
  const focused = focusBotId ? bots.find((b) => b.botId === focusBotId) : null;
  const sig = focused
    ? `focus:${focused.botId}:${focused.lat.toFixed(1)}:${focused.lon.toFixed(1)}`
    : `all:${bots.map((b) => b.botId).sort().join(",")}`;
  useEffect(() => {
    if (!bots.length) return;
    if (focused) {
      map.setView([focused.lat, focused.lon], 6, { animate: true });
    } else if (bots.length === 1) {
      map.setView([bots[0].lat, bots[0].lon], 5);
    } else {
      map.fitBounds(
        bots.map((b) => [b.lat, b.lon] as [number, number]),
        { padding: [50, 50], maxZoom: 7 },
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);
  return null;
}

type RouteData = {
  cities: { name: string; lat: number; lon: number }[];
  legs: { from: string; to: string; source: string; points: [number, number][] }[];
};

export type BotMarker = {
  botId: string;
  name: string;
  lat: number;
  lon: number;
  city: string;
  color: string;
  icon: string;
};

export type EncounterPin = {
  id: number;
  lat: number;
  lon: number;
  label: string;
};

// Basemap follows the day/night theme (keyless on localhost; see Phase 14 notes).
const TILE_DARK = "https://tiles.stadiamaps.com/tiles/alidade_smooth_dark/{z}/{x}/{y}{r}.png";
const TILE_LIGHT = "https://tiles.stadiamaps.com/tiles/alidade_smooth/{z}/{x}/{y}{r}.png";
const TILE_ATTR =
  '&copy; <a href="https://stadiamaps.com/">Stadia Maps</a> &copy; <a href="https://openmaptiles.org/">OpenMapTiles</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';

/** Interactive map of the whole cast: each bot a glowing coloured disc; the
 *  shared road network beneath; pulses where bots have just met. */
export default function ElangoMap({
  bots,
  encounters = [],
  focusBotId = null,
  accent = "#57f1db",
  dark = true,
  reduceMotion = false,
  onSelectBot,
}: {
  bots: BotMarker[];
  encounters?: EncounterPin[];
  focusBotId?: string | null;
  accent?: string;
  dark?: boolean;
  reduceMotion?: boolean;
  onSelectBot?: (botId: string | null) => void;
}) {
  const [route, setRoute] = useState<RouteData>({ cities: [], legs: [] });
  const glided = useGlide(bots, reduceMotion); // markers glide smoothly; framing/icons still key off `bots`

  useEffect(() => {
    const load = () =>
      fetch("/api/route")
        .then((r) => r.json())
        .then(setRoute)
        .catch(() => {});
    load();
    const id = setInterval(load, 8000); // pick up newly-travelled legs
    return () => clearInterval(id);
  }, []);

  // Build one divIcon per bot. Keyed on a stable signature (slug+colour+glyph+focus)
  // so icons only rebuild when the cast/focus changes — not on every position tick
  // (which would flicker + restart the pulse animation).
  const iconSig = bots.map((b) => `${b.botId}:${b.color}:${b.icon}`).join("|") + "|" + (focusBotId ?? "");
  const icons = useMemo(() => {
    const m = new Map<string, L.DivIcon>();
    for (const b of bots) {
      const dim = !!focusBotId && focusBotId !== b.botId;
      m.set(
        b.botId,
        L.divIcon({
          className: "elango-bot-icon",
          html:
            `<div class="elango-bot" style="--bot-color:${b.color}${dim ? ";opacity:.45" : ""}">` +
            '<span class="elango-bot__ring"></span>' +
            `<span class="elango-bot__core"><span class="material-symbols-outlined">${b.icon || "directions_walk"}</span></span>` +
            "</div>",
          iconSize: [44, 44],
          iconAnchor: [22, 22],
        }),
      );
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [iconSig]);

  const encIcon = useMemo(
    () =>
      L.divIcon({
        className: "elango-enc-icon",
        html: '<div class="pulse-container"><span class="pulse-ring"></span><span class="pulse-dot"></span></div>',
        iconSize: [20, 20],
        iconAnchor: [10, 10],
      }),
    [],
  );

  return (
    <MapContainer
      center={[10.8, 78.6]}
      zoom={7}
      scrollWheelZoom
      zoomControl={false}
      style={{ height: "100%", width: "100%", background: dark ? "#0b1326" : "#e7edf7" }}
    >
      <TileLayer key={dark ? "dark" : "light"} attribution={TILE_ATTR} url={dark ? TILE_DARK : TILE_LIGHT} />
      <CameraController bots={bots} focusBotId={focusBotId} />

      {/* shared road network travelled by the cast */}
      {route.legs.map((leg, i) => {
        const travelled = leg.source === "osrm";
        return (
          <Fragment key={`${leg.from}-${leg.to}-${i}`}>
            {travelled && (
              <Polyline
                positions={leg.points}
                interactive={false}
                pathOptions={{ color: accent, weight: 10, opacity: 0.1, lineCap: "round", lineJoin: "round" }}
              />
            )}
            <Polyline
              positions={leg.points}
              interactive={false}
              pathOptions={{
                color: travelled ? accent : "#5a6b8c",
                weight: travelled ? 2.5 : 2,
                opacity: travelled ? 0.55 : 0.4,
                lineCap: "round",
                lineJoin: "round",
                dashArray: travelled ? undefined : "2 7",
              }}
            />
          </Fragment>
        );
      })}

      {route.cities.map((c) => {
        const dot = dark ? "#bacad9" : "#64748b";
        return (
          <CircleMarker
            key={c.name}
            center={[c.lat, c.lon]}
            radius={3}
            pathOptions={{ color: dot, fillColor: dot, fillOpacity: 0.85, weight: 1 }}
          >
            <Tooltip className="elango-tip" direction="top">
              {c.name}
            </Tooltip>
          </CircleMarker>
        );
      })}

      {/* a pulse where two bots have just met */}
      {encounters.map((e) => (
        <Marker key={`enc-${e.id}`} position={[e.lat, e.lon]} icon={encIcon} interactive={false} zIndexOffset={600}>
          <Tooltip direction="top" offset={[0, -8]} className="elango-tip">
            {e.label}
          </Tooltip>
        </Marker>
      ))}

      {/* the cast — positions glided, identity/colour from the live props */}
      {glided.map((b) => {
        return (
          <Marker
            key={b.botId}
            position={[b.lat, b.lon]}
            icon={icons.get(b.botId)}
            zIndexOffset={focusBotId === b.botId ? 1000 : 700}
            eventHandlers={{ click: () => onSelectBot?.(focusBotId === b.botId ? null : b.botId) }}
          >
            <Tooltip
              permanent={focusBotId === b.botId}
              direction="top"
              offset={[0, -24]}
              className="elango-tip"
            >
              {b.name}
              {b.city ? ` · ${b.city}` : ""}
            </Tooltip>
          </Marker>
        );
      })}
    </MapContainer>
  );
}
