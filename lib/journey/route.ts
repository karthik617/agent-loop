import type { LatLon } from "./geo";

export interface Waypoint extends LatLon {
  name: string;
  note: string; // a grounded fact used for arrival flavor
}

/**
 * The pool of real Tamil Nadu places Elango can travel between. The path is no
 * longer a fixed loop — on each arrival he picks his next destination (steered by
 * quests/detours, else proximity + novelty), and the road geometry between any two
 * is fetched from OSM (lib/journey/routing).
 */
export const CITIES: Waypoint[] = [
  { name: "Chennai", lat: 13.0827, lon: 80.2707, note: "the noisy, salt-aired capital by the Bay of Bengal" },
  { name: "Mahabalipuram", lat: 12.6269, lon: 80.1927, note: "shore temples carved straight from granite" },
  { name: "Tiruvannamalai", lat: 12.2253, lon: 79.0747, note: "the great hill of Arunachala and its fire festival" },
  { name: "Puducherry", lat: 11.9416, lon: 79.8083, note: "French streets and a long sea promenade" },
  { name: "Chidambaram", lat: 11.3994, lon: 79.6916, note: "the hall of the cosmic dancer, Nataraja" },
  { name: "Kumbakonam", lat: 10.9617, lon: 79.3881, note: "a town of a hundred temples and strong degree coffee" },
  { name: "Thanjavur", lat: 10.787, lon: 79.1378, note: "the Brihadeeswarar temple's towering vimana" },
  { name: "Tiruchirappalli", lat: 10.7905, lon: 78.7047, note: "the rock fort rising over the Kaveri" },
  { name: "Madurai", lat: 9.9252, lon: 78.1198, note: "the Meenakshi temple and jasmine-scented night markets" },
  { name: "Rameswaram", lat: 9.2876, lon: 79.3129, note: "a sacred island reached by the Pamban bridge" },
  { name: "Tirunelveli", lat: 8.7139, lon: 77.7567, note: "halwa shops and the Nellaiappar temple" },
  { name: "Kanyakumari", lat: 8.0883, lon: 77.5385, note: "land's end, where three seas meet" },
];

/** Back-compat alias — the SVG fallback and a few helpers still read this list. */
export const ROUTE = CITIES;

const BY_NAME = new Map(CITIES.map((c) => [c.name, c]));

export function cityByName(name: string): Waypoint | undefined {
  return BY_NAME.get(name);
}

/** The starting city and its first destination (nearest neighbour). */
export const START_CITY = CITIES[0].name;
