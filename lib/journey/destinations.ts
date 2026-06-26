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
  opts: { votedTarget?: string | null; questTarget?: string | null; visited?: string[]; seed?: number } = {},
): string {
  const here = cityByName(fromCity);
  const candidates = CITIES.filter((c) => c.name !== fromCity);
  if (!candidates.length) return fromCity;

  // 1. the audience decides: a destination the viewers voted for wins outright
  const voted = opts.votedTarget;
  if (voted && voted !== fromCity && cityByName(voted)) return voted;

  // 2. otherwise honour a quest/detour if its target is real and elsewhere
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

/**
 * The nearby options to put to a vote when Elango reaches `forCity`: the closest
 * fresh cities, plus an active quest target (so the audience can vote it up too).
 */
export function nearestCandidates(
  forCity: string,
  opts: { visited?: string[]; questTarget?: string | null; k?: number } = {},
): string[] {
  const here = cityByName(forCity);
  const k = opts.k ?? 3;
  const visited = opts.visited ?? [];
  const ranked = CITIES.filter((c) => c.name !== forCity)
    .map((c) => {
      const dist = here ? haversineKm(here, c) : 0;
      const ri = visited.lastIndexOf(c.name);
      const freshness = ri === -1 ? 0 : (visited.length - ri) <= 2 ? 1 : 0; // recently seen → penalise
      return { name: c.name, score: dist + freshness * 400 };
    })
    .sort((a, b) => a.score - b.score)
    .map((c) => c.name);

  const picks = ranked.slice(0, k);
  const quest = opts.questTarget;
  if (quest && quest !== forCity && cityByName(quest) && !picks.includes(quest)) {
    picks[picks.length - 1] = quest; // make sure the quest target is votable
  }
  return picks;
}
