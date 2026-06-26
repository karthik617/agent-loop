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
  durationSec: number; // free-flow drive time (traffic is applied at tick time)
  source: string;
}

const OSRM = process.env.OSRM_HOST ?? "https://router.project-osrm.org";
const STRAIGHT_KMH = 45; // assumed speed when we only have a straight-line fallback

function straightLeg(fromCity: string, toCity: string, a: LatLon, b: LatLon): Leg {
  const polyline = [a, b];
  const km = polylineKm(polyline);
  return { fromCity, toCity, polyline, km, durationSec: (km / STRAIGHT_KMH) * 3600, source: "straight" };
}

async function fetchOsrm(a: LatLon, b: LatLon): Promise<{ coords: LatLon[]; durationSec: number } | null> {
  if (process.env.ROUTING_OFFLINE === "1") return null;
  const url = `${OSRM}/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=full&geometries=geojson`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const j = (await res.json()) as {
      code?: string;
      routes?: { geometry: { coordinates: [number, number][] }; duration?: number }[];
    };
    const route = j.routes?.[0];
    const coords = route?.geometry?.coordinates;
    if (j.code !== "Ok" || !coords?.length) return null;
    return { coords: coords.map(([lon, lat]) => ({ lat, lon })), durationSec: route?.duration ?? 0 };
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
    const km = row.km;
    return {
      fromCity,
      toCity,
      polyline: row.polyline.map(([lon, lat]) => ({ lat, lon })),
      km,
      durationSec: row.durationSec || (km / STRAIGHT_KMH) * 3600,
      source: row.source,
    };
  }

  const fetched = await fetchOsrm(a, b);
  const leg: Leg = fetched
    ? {
        fromCity,
        toCity,
        polyline: fetched.coords,
        km: polylineKm(fetched.coords),
        durationSec: fetched.durationSec,
        source: "osrm",
      }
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
      durationSec: leg.durationSec,
      source: leg.source,
    })
    .onConflictDoNothing();

  return leg;
}
