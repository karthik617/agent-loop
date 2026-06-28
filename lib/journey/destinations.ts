import { haversineKm } from "./geo";
import { CITIES, cityByName, type Waypoint } from "./route";

/** A city's affinity, as remembered by a bot (lib/memory/places.ts). */
export interface CityAffinity {
  affinity: number; // 0..1
  visitCount: number;
}
/** At/above this a visited place is worth returning to; below it, prefer somewhere new. */
export const REVISIT_THRESHOLD = 0.7;

/** Is this city a lukewarm revisit a human would skip? (visited before, but not loved.) */
function dislikedRevisit(city: string, aff?: Record<string, CityAffinity>): boolean {
  const a = aff?.[city];
  return !!a && a.visitCount > 0 && a.affinity < REVISIT_THRESHOLD;
}

/**
 * Where does a character go next? (Phase 10 dynamic path; Phase 17 deterministic
 * fallback when the navigator LLM is offline.) Steering, in order:
 *   1. an active quest / detour target (set by emergent events, spec 03)
 *   2. otherwise: nearer + novel cities are preferred; places the bot didn't love
 *      are skipped (humans rarely revisit somewhere lukewarm).
 * Pure and deterministic (a seed breaks ties) so the fallback path is replayable.
 */
export function chooseNextDestination(
  fromCity: string,
  opts: {
    votedTarget?: string | null;
    questTarget?: string | null;
    visited?: string[];
    seed?: number;
    affinityByCity?: Record<string, CityAffinity>;
  } = {},
): string {
  const here = cityByName(fromCity);
  let candidates = CITIES.filter((c) => c.name !== fromCity);
  if (!candidates.length) return fromCity;

  // 1. the audience decides: a destination the viewers voted for wins outright
  const voted = opts.votedTarget;
  if (voted && voted !== fromCity && cityByName(voted)) return voted;

  // 2. otherwise honour a quest/detour if its target is real and elsewhere
  const target = opts.questTarget;
  if (target && target !== fromCity && cityByName(target)) return target;

  // 3. drop lukewarm revisits entirely — but never strand the bot with no options
  const aff = opts.affinityByCity;
  if (aff) {
    const fresh = candidates.filter((c) => !dislikedRevisit(c.name, aff));
    if (fresh.length) candidates = fresh;
  }

  // 4. prefer nearer cities, and novel ones (freshness), nudged by how much a
  // loved place still calls. A FIXED proximity scale keeps nearby cities strongly
  // preferred on a worldwide map — bots tour a region step by step.
  const visited = opts.visited ?? [];
  const PROXIMITY_SCALE_KM = 2500;
  const seed = opts.seed ?? 0;

  let best: { city: Waypoint; score: number } | null = null;
  candidates.forEach((c, idx) => {
    const dist = here ? haversineKm(here, c) : 0;
    const proximity = Math.max(0, 1 - dist / PROXIMITY_SCALE_KM); // nearer → higher
    const ri = visited.lastIndexOf(c.name); // -1 = never visited
    const freshness = ri === -1 ? 1 : Math.min(1, (visited.length - ri) / 6); // long ago → higher
    const a = aff?.[c.name];
    const love = a && a.affinity >= REVISIT_THRESHOLD ? (a.affinity - 0.5) * 0.2 : 0; // a beloved place pulls a little
    const jitter = ((seed + idx) % 7) / 100; // tiny deterministic tie-break
    const score = proximity * 0.5 + freshness * 0.45 + love + jitter;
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
  opts: {
    visited?: string[];
    questTarget?: string | null;
    k?: number;
    affinityByCity?: Record<string, CityAffinity>;
  } = {},
): string[] {
  const here = cityByName(forCity);
  const k = opts.k ?? 3;
  const visited = opts.visited ?? [];
  const aff = opts.affinityByCity;
  const pool = CITIES.filter((c) => c.name !== forCity && !dislikedRevisit(c.name, aff));
  const ranked = (pool.length ? pool : CITIES.filter((c) => c.name !== forCity))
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
