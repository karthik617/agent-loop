import type { Perceive, Decide, Act, WorldStateRow, WorldEvent, Quest } from "../db/schema";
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

/** Below this energy, Elango is in peril and the audience is asked to help. */
export const RESCUE_THRESHOLD = 15;

export interface TickResult {
  perceive: Perceive;
  decide: Decide;
  act: Act;
  // pending support amounts consumed this tick (commitTick decrements atomically)
  consumed: { energy: number; rideKm: number };
  next: Pick<
    WorldStateRow,
    | "legIndex"
    | "progress"
    | "lat"
    | "lon"
    | "city"
    | "mood"
    | "energy"
    | "wallet"
    | "totalKm"
    | "tickCount"
    | "moodFlag"
    | "moodUntil"
    | "quest"
    | "needsHelp"
    | "peril"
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
  beat: WorldEvent | null = null,
  cfg: TickConfig = DEFAULT_TICK_CONFIG,
): TickResult {
  const part = partOfDay(now.getHours());
  const resting = part === "night";

  let { legIndex, progress, energy, totalKm } = state;
  const wallet = state.wallet; // unchanged until the support loop (Phase 8)
  const tickCount = state.tickCount + 1;
  const seed = tickCount + state.city.length;

  // viewer support folds in first: coffee/votes restore energy, a bus adds free km
  const pendingEnergy = state.pendingEnergy ?? 0;
  const rideKm = state.pendingRideKm ?? 0;
  energy = Math.min(100, energy + pendingEnergy);

  let movedKm = 0;
  let arrived = false;
  const walkKm = resting ? 0 : cfg.walkKmPerTick;
  let remaining = walkKm + rideKm; // a bus ride covers ground even at rest
  while (remaining > 0.0001) {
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
  // only the walked portion costs energy — the bus ride is free
  if (resting) energy = Math.min(100, energy + cfg.nightRecovery);
  else energy = Math.max(cfg.energyFloor, energy - walkKm * cfg.energyDecayPerKm);

  const pos = positionAt(legIndex, progress);
  const here = legFrom(legIndex); // last waypoint passed
  const heading = legTo(legIndex); // next waypoint
  const city = arrived ? here.name : state.city || here.name;

  // ---- emergent beat: mood override (a beat colours his mood for a while) ----
  let moodFlag = state.moodFlag ?? null;
  let moodUntil = state.moodUntil ?? 0;
  let beatMood: string | null = null;
  if (beat?.effect.mood) {
    beatMood = beat.effect.mood;
    moodFlag = beat.effect.mood;
    moodUntil = tickCount + (beat.effect.moodTicks ?? 4);
  } else if (moodUntil > tickCount && moodFlag) {
    beatMood = moodFlag; // carry an in-progress mood beat
  } else {
    moodFlag = null;
    moodUntil = 0;
  }

  // ---- emergent beat: quest lifecycle (a deadline arc across ticks) ----
  let quest: Quest | null = state.quest ?? null;
  let questDone = false;
  if (beat && (beat.effect.questText || (beat.beat === "detour" && beat.effect.targetCity))) {
    quest = {
      text: beat.effect.questText ?? `Drawn toward ${beat.effect.targetCity}`,
      targetCity: beat.effect.targetCity ?? city,
      deadlineTick: beat.effect.questDeadlineTick ?? tickCount + 30,
    };
  } else if (quest) {
    if (arrived && city === quest.targetCity) {
      questDone = true;
      quest = null;
    } else if (tickCount > quest.deadlineTick) {
      quest = null; // missed it
    }
  }

  // ---- stakes: is he in peril and in need of the audience? ----
  const needsHelp = (beat?.effect.needsHelp ?? false) || energy < RESCUE_THRESHOLD;
  const peril = beat?.effect.needsHelp
    ? beat.text
    : energy < RESCUE_THRESHOLD
      ? "Running on empty — Elango needs a coffee or a bus, badly."
      : null;

  const hot = senses.weather ? senses.weather.tempC >= 36 : false;
  const normalMood = resting
    ? "sleepy"
    : arrived
      ? "delighted"
      : energy < 25 || hot
        ? "weary"
        : "content";
  const mood = beatMood ?? (needsHelp ? "desperate" : normalMood);

  const intent = needsHelp ? "struggling" : resting ? "resting" : arrived ? "arriving" : "walking";

  let baseLine: string;
  if (beat) baseLine = beat.text;
  else if (questDone) baseLine = `Made it to ${city} — right in time! ${arrivingLine(legFrom(legIndex), seed)}`;
  else if (resting) baseLine = restingLine(here, seed);
  else if (arrived) baseLine = arrivingLine(legFrom(legIndex), seed);
  else baseLine = walkingLine(part, heading, seed);
  // a beat already speaks for itself; don't double up the weather aside
  const aside = beat ? "" : weatherAside(senses.weather);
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

  // The Director wakes the Voice (warm) on the moments that deserve it: a beat,
  // an arrival, peril, a quest payoff, or a genuine mood shift. Calm walking stays free.
  const moodChanged = mood !== state.mood;
  const route = beat || arrived || questDone || needsHelp || moodChanged ? ["voice"] : [];

  // emotion×shareability proxy — the budget guard spends here, not on every tick
  const spend = beat
    ? beat.score
    : needsHelp
      ? 0.7
      : arrived
        ? 0.45
        : moodChanged
          ? 0.3
          : 0;

  const decide: Decide = { mood, intent, route, spend };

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
    consumed: { energy: pendingEnergy, rideKm },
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
      moodFlag,
      moodUntil,
      quest,
      needsHelp,
      peril,
    },
  };
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}
