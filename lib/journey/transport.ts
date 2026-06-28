/**
 * How a character gets from city to city (Phase 17).
 *
 * Real people weigh cost vs comfort vs speed: a flight is fast but pricey, a
 * train is the comfortable middle, a bus is the budget option, walking is free
 * but slow and tiring, and a boat crosses water. The navigator LLM *chooses* a
 * mode; the hot path then enforces its cost / speed / energy deterministically.
 *
 * Relative scale (coins per km): flight > boat > train > bus > walk(free).
 */
import type { TransportKey } from "../db/schema";

export interface TransportMode {
  key: TransportKey;
  label: string; // narration fragment, e.g. "by train"
  costPerKm: number; // coins per km
  kmh: number; // cruising speed
  comfort: number; // 0..1 (higher = nicer ride)
  energyPerKm: number; // energy drained per km (walking tires; vehicles rest you)
}

export const MODES: Record<TransportKey, TransportMode> = {
  walk: { key: "walk", label: "on foot", costPerKm: 0.0, kmh: 5, comfort: 0.25, energyPerKm: 0.06 },
  bus: { key: "bus", label: "by bus", costPerKm: 0.06, kmh: 60, comfort: 0.45, energyPerKm: 0.01 },
  train: { key: "train", label: "by train", costPerKm: 0.1, kmh: 90, comfort: 0.75, energyPerKm: 0.005 },
  flight: { key: "flight", label: "by plane", costPerKm: 0.22, kmh: 750, comfort: 0.6, energyPerKm: 0.0 },
  boat: { key: "boat", label: "by boat", costPerKm: 0.14, kmh: 35, comfort: 0.55, energyPerKm: 0.0 },
};

/** Legs longer than this with no road become a flight/boat hop (matches the hot path's transit rule). */
export const TRANSIT_KM = 400;
/** Vehicles at or above this speed ignore traffic and don't pause at night (flight/boat). */
export const FAST_KMH = 300;

/** A no-road leg longer than TRANSIT_KM is an ocean / cross-border hop — fly or sail it. */
export function isTransitLeg(km: number, source: string): boolean {
  return source !== "osrm" && km > TRANSIT_KM;
}

/** Which modes make sense for a leg, given its distance and whether a road exists. */
export function availableModes(km: number, source: string): TransportMode[] {
  if (isTransitLeg(km, source)) {
    // ocean / very long hop: always flyable; medium crossings can also go by sea
    return km <= 8000 ? [MODES.boat, MODES.flight] : [MODES.flight];
  }
  // a road exists (or a short gap we treat like road): ground transport
  const modes: TransportMode[] = [];
  if (km <= 40) modes.push(MODES.walk); // only short hops are walkable
  modes.push(MODES.bus);
  if (km >= 120) modes.push(MODES.train); // trains for the longer ground legs
  return modes;
}

/** The cost of a whole leg by a given mode. */
export function legCostFor(mode: TransportMode, km: number): number {
  return mode.costPerKm * km;
}

/** The cheapest mode the wallet can afford for a leg — the deterministic fallback. */
export function cheapestAffordable(km: number, source: string, wallet: number): TransportMode {
  const modes = availableModes(km, source);
  const affordable = modes.filter((m) => legCostFor(m, km) <= wallet);
  const pool = affordable.length ? affordable : modes; // if nothing is affordable, take the cheapest anyway
  return pool.reduce((a, b) => (a.costPerKm <= b.costPerKm ? a : b));
}

/** A coarse affordability label for the decision menu. */
export function costHint(km: number, mode: TransportMode): "free" | "cheap" | "moderate" | "pricey" {
  const c = legCostFor(mode, km);
  if (c <= 0) return "free";
  if (c < 30) return "cheap";
  if (c < 120) return "moderate";
  return "pricey";
}

/** Resolve a mode key safely (unknown → walk). */
export function modeByKey(key: string | null | undefined): TransportMode {
  return (key && MODES[key as TransportKey]) || MODES.walk;
}
