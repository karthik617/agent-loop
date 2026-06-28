import type { LatLon } from "./geo";

export interface Waypoint extends LatLon {
  name: string;
  note: string; // a grounded fact used for arrival flavor
}

/**
 * The pool of real places the cast can travel between — now WORLDWIDE (Phase 16).
 * On each arrival a bot picks its next destination (steered by quests/scenarios,
 * else proximity + novelty); road geometry between near places comes from OSM
 * (lib/journey/routing), and long ocean-crossing hops fall back to a great-circle
 * "transit" leg (a flight/voyage). Chennai stays Elango's home + the default start.
 */
export const CITIES: Waypoint[] = [
  // — South India (Elango's home region) —
  { name: "Chennai", lat: 13.0827, lon: 80.2707, note: "the noisy, salt-aired Tamil capital by the Bay of Bengal" },
  { name: "Madurai", lat: 9.9252, lon: 78.1198, note: "the Meenakshi temple and jasmine-scented night markets" },
  { name: "Bengaluru", lat: 12.9716, lon: 77.5946, note: "India's garden city of gardens and cafés" },
  { name: "Mumbai", lat: 19.076, lon: 72.8777, note: "the city of dreams that never sleeps" },
  { name: "Delhi", lat: 28.6139, lon: 77.209, note: "Mughal domes and roaring bazaars" },
  { name: "Kolkata", lat: 22.5726, lon: 88.3639, note: "trams, poetry and Bengali sweets" },
  // — Asia —
  { name: "Colombo", lat: 6.9271, lon: 79.8612, note: "a humid harbour city of spice and surf" },
  { name: "Kathmandu", lat: 27.7172, lon: 85.324, note: "temple bells under the Himalaya" },
  { name: "Bangkok", lat: 13.7563, lon: 100.5018, note: "canals, gold temples and street woks" },
  { name: "Singapore", lat: 1.3521, lon: 103.8198, note: "a garden of glass towers and hawker stalls" },
  { name: "Hong Kong", lat: 22.3193, lon: 114.1694, note: "neon harbour and mountain trams" },
  { name: "Tokyo", lat: 35.6762, lon: 139.6503, note: "where ancient shrines meet electric streets" },
  { name: "Seoul", lat: 37.5665, lon: 126.978, note: "palaces, night markets and mountain air" },
  { name: "Beijing", lat: 39.9042, lon: 116.4074, note: "the great wall's city of red walls" },
  { name: "Dubai", lat: 25.2048, lon: 55.2708, note: "a desert oasis of impossible towers" },
  { name: "Istanbul", lat: 41.0082, lon: 28.9784, note: "where two continents share a strait" },
  // — Europe —
  { name: "Athens", lat: 37.9838, lon: 23.7275, note: "marble ruins under an olive sun" },
  { name: "Rome", lat: 41.9028, lon: 12.4964, note: "fountains, ruins and impossible gelato" },
  { name: "Paris", lat: 48.8566, lon: 2.3522, note: "river lights and corner cafés" },
  { name: "Barcelona", lat: 41.3851, lon: 2.1734, note: "Gaudí's curves by a warm sea" },
  { name: "London", lat: 51.5074, lon: -0.1278, note: "grey skies and a thousand stories" },
  { name: "Amsterdam", lat: 52.3676, lon: 4.9041, note: "canals, bicycles and gabled houses" },
  { name: "Reykjavik", lat: 64.1466, lon: -21.9426, note: "lava fields and northern lights" },
  // — Africa —
  { name: "Cairo", lat: 30.0444, lon: 31.2357, note: "pyramids at the desert's edge" },
  { name: "Marrakech", lat: 31.6295, lon: -7.9811, note: "a red city of souks and spice" },
  { name: "Nairobi", lat: -1.2864, lon: 36.8172, note: "highland air on the savanna's rim" },
  { name: "Cape Town", lat: -33.9249, lon: 18.4241, note: "a table mountain between two oceans" },
  { name: "Zanzibar", lat: -6.1659, lon: 39.2026, note: "clove-scented lanes by a turquoise sea" },
  // — Americas —
  { name: "New York", lat: 40.7128, lon: -74.006, note: "the city that never sleeps" },
  { name: "Mexico City", lat: 19.4326, lon: -99.1332, note: "Aztec stones beneath a high valley" },
  { name: "Havana", lat: 23.1136, lon: -82.3666, note: "vintage cars and salt-worn facades" },
  { name: "Lima", lat: -12.0464, lon: -77.0428, note: "a desert capital above the Pacific" },
  { name: "Cusco", lat: -13.5319, lon: -71.9675, note: "the Inca navel high in the Andes" },
  { name: "Rio de Janeiro", lat: -22.9068, lon: -43.1729, note: "mountains, beaches and samba" },
  { name: "Buenos Aires", lat: -34.6037, lon: -58.3816, note: "tango on grand boulevards" },
  { name: "San Francisco", lat: 37.7749, lon: -122.4194, note: "fog over a golden bridge" },
  // — Oceania —
  { name: "Sydney", lat: -33.8688, lon: 151.2093, note: "a harbour city of sails and surf" },
  { name: "Auckland", lat: -36.8485, lon: 174.7633, note: "green isles between two harbours" },
  { name: "Honolulu", lat: 21.3069, lon: -157.8583, note: "volcanic shores in the mid-Pacific" },
];

/** Back-compat alias — the SVG fallback and a few helpers still read this list. */
export const ROUTE = CITIES;

const BY_NAME = new Map(CITIES.map((c) => [c.name, c]));

export function cityByName(name: string): Waypoint | undefined {
  return BY_NAME.get(name);
}

/** The starting city and its first destination (nearest neighbour). */
export const START_CITY = CITIES[0].name;
