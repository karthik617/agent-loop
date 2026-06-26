"use client";

import { useEffect, useState } from "react";
import { MapContainer, TileLayer, Polyline, CircleMarker, Tooltip } from "react-leaflet";
import "leaflet/dist/leaflet.css";

type RouteData = {
  cities: { name: string; lat: number; lon: number }[];
  legs: { from: string; to: string; source: string; points: [number, number][] }[];
};

/** Interactive OpenStreetMap of Elango's dynamic road journey + live position. */
export default function ElangoMap({ pos }: { pos: { lat: number; lon: number; city: string } | null }) {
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

  return (
    <MapContainer
      center={[10.8, 78.6]}
      zoom={7}
      scrollWheelZoom
      style={{ height: 320, width: "100%", borderRadius: 8, background: "#0b0f14" }}
    >
      <TileLayer
        attribution='&copy; OpenStreetMap'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      {route.legs.map((leg, i) => (
        <Polyline
          key={`${leg.from}-${leg.to}-${i}`}
          positions={leg.points}
          pathOptions={{ color: leg.source === "osrm" ? "#10b981" : "#6b7280", weight: 4, opacity: 0.8 }}
        />
      ))}
      {route.cities.map((c) => (
        <CircleMarker
          key={c.name}
          center={[c.lat, c.lon]}
          radius={4}
          pathOptions={{ color: "#a1a1aa", fillColor: "#a1a1aa", fillOpacity: 1 }}
        >
          <Tooltip>{c.name}</Tooltip>
        </CircleMarker>
      ))}
      {pos && (
        <CircleMarker
          center={[pos.lat, pos.lon]}
          radius={8}
          pathOptions={{ color: "#10b981", fillColor: "#10b981", fillOpacity: 0.9 }}
        >
          <Tooltip permanent direction="top">
            Elango{pos.city ? ` · ${pos.city}` : ""}
          </Tooltip>
        </CircleMarker>
      )}
    </MapContainer>
  );
}
