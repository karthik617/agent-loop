/**
 * Real road geometry between two cities, from OSM via the public OSRM service.
 * Fetched once and cached in Postgres (leg_geometry). When OSRM is unreachable we
 * degrade to a straight 2-point line — the loop keeps moving, just less curvy.
 *
 *   OSRM_HOST   override the router (default: public demo, driving profile)
 *   ROUTING_OFFLINE=1   skip the network entirely (always straight lines)
 */
import { eq } from "drizzle-orm";
import { db } from "../db";
import { legGeometry } from "../db/schema";
import { polylineKm, type LatLon } from "./geo";
import { cityByName } from "./route";

export interface Leg {
  fromCity: string;
  toCity: string;
  polyline: LatLon[];
  km: number;
  source: string;
}

const OSRM = process.env.OSRM_HOST ?? "https://router.project-osrm.org";

function straightLeg(fromCity: string, toCity: string, a: LatLon, b: LatLon): Leg {
  const polyline = [a, b];
  return { fromCity, toCity, polyline, km: polylineKm(polyline), source: "straight" };
}

async function fetchOsrm(a: LatLon, b: LatLon): Promise<LatLon[] | null> {
  if (process.env.ROUTING_OFFLINE === "1") return null;
  const url = `${OSRM}/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=full&geometries=geojson`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const j = (await res.json()) as {
      code?: string;
      routes?: { geometry: { coordinates: [number, number][] } }[];
    };
    const coords = j.routes?.[0]?.geometry?.coordinates;
    if (j.code !== "Ok" || !coords?.length) return null;
    return coords.map(([lon, lat]) => ({ lat, lon }));
  } catch {
    return null;
  }
}

/** Get a leg's road geometry: cache → OSM → straight-line fallback. */
export async function getLeg(fromCity: string, toCity: string): Promise<Leg> {
  const a = cityByName(fromCity);
  const b = cityByName(toCity);
  if (!a || !b) throw new Error(`unknown city in leg ${fromCity}→${toCity}`);

  const id = `${fromCity}→${toCity}`;
  const cached = await db.select().from(legGeometry).where(eq(legGeometry.id, id)).limit(1);
  if (cached.length) {
    const row = cached[0];
    return {
      fromCity,
      toCity,
      polyline: row.polyline.map(([lon, lat]) => ({ lat, lon })),
      km: row.km,
      source: row.source,
    };
  }

  const coords = await fetchOsrm(a, b);
  const leg = coords
    ? { fromCity, toCity, polyline: coords, km: polylineKm(coords), source: "osrm" }
    : straightLeg(fromCity, toCity, a, b);

  // cache it (ignore conflicts from a concurrent fetch)
  await db
    .insert(legGeometry)
    .values({
      id,
      fromCity,
      toCity,
      polyline: leg.polyline.map((p) => [p.lon, p.lat] as [number, number]),
      km: leg.km,
      source: leg.source,
    })
    .onConflictDoNothing();

  return leg;
}
