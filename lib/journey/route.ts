import { haversineKm, lerpPoint, clamp01, type LatLon } from "./geo";

export interface Waypoint extends LatLon {
  name: string;
  note: string; // a grounded fact used for arrival flavor
}

/**
 * A real Tamil Nadu temple-and-coast circuit, north to south (~700km).
 * Elango walks it leg by leg; the route wraps so the character lives on.
 */
export const ROUTE: Waypoint[] = [
  { name: "Chennai", lat: 13.0827, lon: 80.2707, note: "the noisy, salt-aired capital by the Bay of Bengal" },
  { name: "Mahabalipuram", lat: 12.6269, lon: 80.1927, note: "shore temples carved straight from granite" },
  { name: "Puducherry", lat: 11.9416, lon: 79.8083, note: "French streets and a long sea promenade" },
  { name: "Chidambaram", lat: 11.3994, lon: 79.6916, note: "the hall of the cosmic dancer, Nataraja" },
  { name: "Kumbakonam", lat: 10.9617, lon: 79.3881, note: "a town of a hundred temples and strong degree coffee" },
  { name: "Thanjavur", lat: 10.787, lon: 79.1378, note: "the Brihadeeswarar temple's towering vimana" },
  { name: "Tiruchirappalli", lat: 10.7905, lon: 78.7047, note: "the rock fort rising over the Kaveri" },
  { name: "Madurai", lat: 9.9252, lon: 78.1198, note: "the Meenakshi temple and jasmine-scented night markets" },
  { name: "Rameswaram", lat: 9.2876, lon: 79.3129, note: "a sacred island reached by the Pamban bridge" },
  { name: "Kanyakumari", lat: 8.0883, lon: 77.5385, note: "land's end, where three seas meet" },
];

export const LEG_COUNT = ROUTE.length; // wraps: last leg goes back to Chennai

/** Distance of leg i (from waypoint i to i+1, wrapping). */
export function legKm(i: number): number {
  const a = ROUTE[i % LEG_COUNT];
  const b = ROUTE[(i + 1) % LEG_COUNT];
  return haversineKm(a, b);
}

/** Current position given a leg index and 0..1 progress along it. */
export function positionAt(legIndex: number, progress: number): LatLon {
  const a = ROUTE[legIndex % LEG_COUNT];
  const b = ROUTE[(legIndex + 1) % LEG_COUNT];
  return lerpPoint(a, b, clamp01(progress));
}

export function legFrom(legIndex: number): Waypoint {
  return ROUTE[legIndex % LEG_COUNT];
}

export function legTo(legIndex: number): Waypoint {
  return ROUTE[(legIndex + 1) % LEG_COUNT];
}
