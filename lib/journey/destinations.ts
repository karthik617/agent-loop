import { haversineKm } from "./geo";
import { CITIES, cityByName, type Waypoint } from "./route";

/**
 * Where does Elango go next? (Phase 10 — dynamic path.) Steering, in order:
 *   1. an active quest / detour target (set by emergent events, spec 03)
 *   2. otherwise: nearer + less-recently-visited cities are preferred
 * Pure and deterministic (a seed breaks ties) so the journey is replayable.
 */
export function chooseNextDestination(
  fromCity: string,
  opts: { questTarget?: string | null; visited?: string[]; seed?: number } = {},
): string {
  const here = cityByName(fromCity);
  const candidates = CITIES.filter((c) => c.name !== fromCity);
  if (!candidates.length) return fromCity;

  // 1. honour a quest/detour if its target is real and not where we already are
  const target = opts.questTarget;
  if (target && target !== fromCity && cityByName(target)) return target;

  // 2. prefer nearer cities, and ones not visited recently (freshness)
  const visited = opts.visited ?? [];
  const maxKm = Math.max(...candidates.map((c) => (here ? haversineKm(here, c) : 1))) || 1;
  const seed = opts.seed ?? 0;

  let best: { city: Waypoint; score: number } | null = null;
  candidates.forEach((c, idx) => {
    const dist = here ? haversineKm(here, c) : 0;
    const proximity = 1 - dist / maxKm; // nearer → higher
    const ri = visited.lastIndexOf(c.name); // -1 = never visited
    const freshness = ri === -1 ? 1 : Math.min(1, (visited.length - ri) / 6); // long ago → higher
    const jitter = ((seed + idx) % 7) / 100; // tiny deterministic tie-break
    const score = proximity * 0.5 + freshness * 0.45 + jitter;
    if (!best || score > best.score) best = { city: c, score };
  });

  return best!.city.name;
}
