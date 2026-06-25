import type { Perceive, Decide, Act, WorldStateRow } from "../db/schema";
import { legKm, legFrom, legTo, positionAt, LEG_COUNT } from "../journey/route";
import { partOfDay, walkingLine, arrivingLine, restingLine } from "./templates";

export interface TickConfig {
  walkKmPerTick: number; // compressed time: how far he covers per tick
  energyDecayPerKm: number;
  nightRecovery: number; // energy regained per resting tick
  energyFloor: number;
}

export const DEFAULT_TICK_CONFIG: TickConfig = {
  walkKmPerTick: 18,
  energyDecayPerKm: 0.06,
  nightRecovery: 22,
  energyFloor: 5,
};

export interface TickResult {
  perceive: Perceive;
  decide: Decide;
  act: Act;
  next: Pick<
    WorldStateRow,
    "legIndex" | "progress" | "lat" | "lon" | "city" | "mood" | "energy" | "wallet" | "totalKm" | "tickCount"
  >;
}

/**
 * The hot path, as a pure function: perceive → decide → act.
 * No LLM, no I/O — deterministic given (state, now). The worker times this and
 * persists the result; the <200ms liveness budget is trivially met here.
 */
export function runTick(
  state: WorldStateRow,
  now: Date,
  cfg: TickConfig = DEFAULT_TICK_CONFIG,
): TickResult {
  const part = partOfDay(now.getHours());
  const resting = part === "night";

  let { legIndex, progress, energy, totalKm } = state;
  const wallet = state.wallet; // unchanged until the support loop (Phase 8)
  const tickCount = state.tickCount + 1;
  const seed = tickCount + state.city.length;

  let movedKm = 0;
  let arrived = false;

  if (resting) {
    energy = Math.min(100, energy + cfg.nightRecovery);
  } else {
    // advance along the current leg, carrying over into the next as needed
    let remaining = cfg.walkKmPerTick;
    while (remaining > 0) {
      const legLen = Math.max(0.001, legKm(legIndex));
      const kmLeftOnLeg = legLen * (1 - progress);
      if (remaining < kmLeftOnLeg) {
        progress += remaining / legLen;
        movedKm += remaining;
        remaining = 0;
      } else {
        movedKm += kmLeftOnLeg;
        remaining -= kmLeftOnLeg;
        legIndex = (legIndex + 1) % LEG_COUNT;
        progress = 0;
        arrived = true;
      }
    }
    totalKm += movedKm;
    energy = Math.max(cfg.energyFloor, energy - movedKm * cfg.energyDecayPerKm);
  }

  const pos = positionAt(legIndex, progress);
  const here = legFrom(legIndex); // last waypoint passed
  const heading = legTo(legIndex); // next waypoint
  const city = arrived ? here.name : state.city || here.name;

  const mood = resting
    ? "sleepy"
    : arrived
      ? "delighted"
      : energy < 25
        ? "weary"
        : "content";

  const intent = resting ? "resting" : arrived ? "arriving" : "walking";

  const storyTemplate = resting
    ? restingLine(here, seed)
    : arrived
      ? arrivingLine(legFrom(legIndex), seed)
      : walkingLine(part, heading, seed);

  const perceive: Perceive = {
    lat: pos.lat,
    lon: pos.lon,
    city,
    partOfDay: part,
    weather: null, // real weather lands in Phase 2
    memory: [], // recall lands in Phase 5
  };

  const decide: Decide = {
    mood,
    intent,
    route: [], // Phase 1 is hot-only; warm/cold organs join in Phase 3+
    spend: 0,
  };

  const act: Act = {
    movedKm: round(movedKm),
    energy: round(energy),
    wallet,
    storyTemplate,
  };

  return {
    perceive,
    decide,
    act,
    next: {
      legIndex,
      progress,
      lat: pos.lat,
      lon: pos.lon,
      city,
      mood,
      energy,
      wallet,
      totalKm,
      tickCount,
    },
  };
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}
