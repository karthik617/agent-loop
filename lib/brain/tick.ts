import type { Perceive, Decide, Act, WorldStateRow } from "../db/schema";
import { legKm, legFrom, legTo, positionAt, LEG_COUNT } from "../journey/route";
import { partOfDay, walkingLine, arrivingLine, restingLine } from "./templates";
import { weatherAside, type WeatherObs } from "../perceive/weather";
import type { MoonInfo } from "../perceive/sky";

/** Real-world senses gathered (async, cached) by the worker before the tick. */
export interface Senses {
  weather: WeatherObs | null;
  moon: MoonInfo;
}

const NO_SENSES: Senses = { weather: null, moon: { phase: "unknown", illumination: 0 } };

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
  senses: Senses = NO_SENSES,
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

  const hot = senses.weather ? senses.weather.tempC >= 36 : false;
  const mood = resting
    ? "sleepy"
    : arrived
      ? "delighted"
      : energy < 25 || hot
        ? "weary"
        : "content";

  const intent = resting ? "resting" : arrived ? "arriving" : "walking";

  const baseLine = resting
    ? restingLine(here, seed)
    : arrived
      ? arrivingLine(legFrom(legIndex), seed)
      : walkingLine(part, heading, seed);
  const aside = weatherAside(senses.weather); // grounded reaction, or ""
  const storyTemplate = aside ? `${baseLine} ${aside}` : baseLine;

  const perceive: Perceive = {
    lat: pos.lat,
    lon: pos.lon,
    city,
    partOfDay: part,
    weather: senses.weather ? senses.weather.text : null,
    tempC: senses.weather ? round(senses.weather.tempC) : null,
    moon: senses.moon.phase,
    memory: [], // recall lands in Phase 5
  };

  // The Director wakes the Voice (warm) on the moments that deserve it: an
  // arrival, or a genuine mood shift. Calm walking stays template-only and free.
  const moodChanged = mood !== state.mood;
  const route = arrived || moodChanged ? ["voice"] : [];

  const decide: Decide = {
    mood,
    intent,
    route,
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
