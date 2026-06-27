"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { MapContainer, TileLayer, Polyline, CircleMarker, Marker, Tooltip } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

type RouteData = {
  cities: { name: string; lat: number; lon: number }[];
  legs: { from: string; to: string; source: string; points: [number, number][] }[];
};

// Basemap. Stadia "Alidade Smooth Dark" is the best-looking dark basemap and
// renders keyless on localhost. For a non-localhost deploy, add a free Stadia
// API key / domain allowlist (https://stadiamaps.com), or swap to the keyless
// CARTO line below — it needs no account but looks flatter.
const TILE_URL = "https://tiles.stadiamaps.com/tiles/alidade_smooth_dark/{z}/{x}/{y}{r}.png";
const TILE_ATTR =
  '&copy; <a href="https://stadiamaps.com/">Stadia Maps</a> &copy; <a href="https://openmaptiles.org/">OpenMapTiles</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
// Keyless production fallback:
// const TILE_URL = "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png";

/** Interactive dark-themed map of Elango's road journey + a glowing live position.
 *  `accent` is the live time/weather colour; the route + marker share it. */
export default function ElangoMap({
  pos,
  accent = "#57f1db",
}: {
  pos: { lat: number; lon: number; city: string } | null;
  accent?: string;
}) {
  const [route, setRoute] = useState<RouteData>({ cities: [], legs: [] });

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

  // Elango's marker: a glowing teal disc with a walking glyph + a pulse halo.
  const botIcon = useMemo(
    () =>
      L.divIcon({
        className: "elango-bot-icon",
        html:
          '<div class="elango-bot">' +
          '<span class="elango-bot__ring"></span>' +
          '<span class="elango-bot__core"><span class="material-symbols-outlined">directions_walk</span></span>' +
          "</div>",
        iconSize: [44, 44],
        iconAnchor: [22, 22],
      }),
    [],
  );

  return (
    <MapContainer
      center={[10.8, 78.6]}
      zoom={7}
      scrollWheelZoom
      zoomControl={false}
      style={{ height: "100%", width: "100%", background: "#0b1326" }}
    >
      <TileLayer attribution={TILE_ATTR} url={TILE_URL} />

      {route.legs.map((leg, i) => {
        const travelled = leg.source === "osrm";
        return (
          <Fragment key={`${leg.from}-${leg.to}-${i}`}>
            {/* soft glow halo beneath the travelled path */}
            {travelled && (
              <Polyline
                positions={leg.points}
                interactive={false}
                pathOptions={{ color: accent, weight: 12, opacity: 0.16, lineCap: "round", lineJoin: "round" }}
              />
            )}
            {/* crisp line on top */}
            <Polyline
              positions={leg.points}
              interactive={false}
              pathOptions={{
                color: travelled ? accent : "#5a6b8c",
                weight: travelled ? 3.5 : 2.5,
                opacity: travelled ? 0.95 : 0.5,
                lineCap: "round",
                lineJoin: "round",
                dashArray: travelled ? undefined : "2 7",
              }}
            />
          </Fragment>
        );
      })}

      {route.cities.map((c) => (
        <CircleMarker
          key={c.name}
          center={[c.lat, c.lon]}
          radius={3.5}
          pathOptions={{ color: "#bacad9", fillColor: "#bacad9", fillOpacity: 0.9, weight: 1 }}
        >
          <Tooltip className="elango-tip" direction="top">
            {c.name}
          </Tooltip>
        </CircleMarker>
      ))}

      {pos && (
        <Marker position={[pos.lat, pos.lon]} icon={botIcon} zIndexOffset={1000}>
          <Tooltip permanent direction="top" offset={[0, -24]} className="elango-tip">
            Elango{pos.city ? ` · ${pos.city}` : ""}
          </Tooltip>
        </Marker>
      )}
    </MapContainer>
  );
}
