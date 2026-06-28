/**
 * Encounter detection (Phase 15) — pure. Given every bot's post-tick position,
 * find pairs that are co-located or have crossed paths. Dedupe + persistence +
 * dialogue happen in the worker (so this stays a deterministic, testable function).
 */
import { haversineKm } from "../journey/geo";

export interface EncounterInput {
  botId: string;
  name: string;
  lat: number;
  lon: number;
  city: string; // the bot's current city ("the road" when mid-leg)
  mood: string;
}

export interface EncounterPair {
  pair: string; // canonical "slugA|slugB" (sorted) — the dedupe key
  a: EncounterInput;
  b: EncounterInput;
  city: string; // where the meeting reads as happening
  km: number; // how far apart they were
  sameCity: boolean;
}

const isRealCity = (c: string) => !!c && c !== "the road";

/**
 * Pairs within `radiusKm` of each other (co-located in a city counts even at 0km).
 * O(n²) over the cast — fine for a small cast; cap CAST_SIZE if it grows.
 */
export function detectEncounters(bots: EncounterInput[], radiusKm: number): EncounterPair[] {
  const out: EncounterPair[] = [];
  for (let i = 0; i < bots.length; i++) {
    for (let j = i + 1; j < bots.length; j++) {
      const a = bots[i];
      const b = bots[j];
      const sameCity = isRealCity(a.city) && a.city === b.city;
      const km = haversineKm(a, b);
      if (!sameCity && km > radiusKm) continue;
      const pair = [a.botId, b.botId].sort().join("|");
      const city = sameCity ? a.city : isRealCity(a.city) ? a.city : b.city || "the road";
      // keep the pair ordering canonical so a|b and b|a render identically
      const [first, second] = a.botId <= b.botId ? [a, b] : [b, a];
      out.push({ pair, a: first, b: second, city, km: Math.round(km * 10) / 10, sameCity });
    }
  }
  return out;
}
