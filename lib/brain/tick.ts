import type { Perceive, Decide, Act, WorldStateRow, WorldEvent, Quest } from "../db/schema";
import { cityByName, type Waypoint } from "../journey/route";
import { positionAlong, polylineKm, type LatLon } from "../journey/geo";
import { chooseNextDestination } from "../journey/destinations";
import type { Leg } from "../journey/routing";
import { trafficAt } from "../journey/traffic";
import { partOfDay, walkingLine, arrivingLine, restingLine } from "./templates";
import { weatherAside, type WeatherObs } from "../perceive/weather";
import type { MoonInfo } from "../perceive/sky";

const UNKNOWN: Waypoint = { name: "the road", note: "somewhere on the way", lat: 0, lon: 0 };

/** A straight 2-point leg from the state's current cities — the fallback when the
 *  worker hasn't supplied real OSM geometry (and the default in unit tests). */
function defaultLeg(state: WorldStateRow): Leg {
  const a = cityByName(state.fromCity) ?? { ...UNKNOWN, lat: state.lat, lon: state.lon };
  const b = cityByName(state.toCity) ?? a;
  const polyline: LatLon[] = [
    { lat: a.lat, lon: a.lon },
    { lat: b.lat, lon: b.lon },
  ];
  const km = polylineKm(polyline);
  return {
    fromCity: state.fromCity,
    toCity: state.toCity,
    polyline,
    km,
    durationSec: (km / 45) * 3600, // ~45 km/h assumed when no real road time
    source: "straight",
  };
}

/** Real-world senses gathered (async, cached) by the worker before the tick. */
export interface Senses {
  weather: WeatherObs | null;
  moon: MoonInfo;
}

const NO_SENSES: Senses = { weather: null, moon: { phase: "unknown", illumination: 0 } };

export interface TickConfig {
  walkKmPerTick: number; // fallback pace when a leg has no road duration
  minutesPerTick: number; // in-world minutes advanced each tick (drives realistic speed)
  energyDecayPerKm: number;
  nightRecovery: number; // energy regained per resting tick
  energyFloor: number;
}

export const DEFAULT_TICK_CONFIG: TickConfig = {
  walkKmPerTick: 18,
  minutesPerTick: 20,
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
    | "fromCity"
    | "toCity"
    | "visited"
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
  leg?: Leg,
  votedTarget: string | null = null,
  cfg: TickConfig = DEFAULT_TICK_CONFIG,
): TickResult {
  const part = partOfDay(now.getHours());
  const resting = part === "night";
  const activeLeg = leg ?? defaultLeg(state);
  const legKmVal = Math.max(0.001, activeLeg.km);

  let { energy, totalKm } = state;
  const wallet = state.wallet; // unchanged until the support loop (Phase 8)
  const tickCount = state.tickCount + 1;
  const seed = tickCount + (state.city?.length ?? 0);

  // viewer support folds in first: coffee/votes restore energy, a bus adds free km
  const pendingEnergy = state.pendingEnergy ?? 0;
  const rideKm = state.pendingRideKm ?? 0;
  energy = Math.min(100, energy + pendingEnergy);

  // realistic pace: distance = in-world minutes × road speed ÷ traffic (Phase 13)
  const traffic = trafficAt(now.getHours());
  const freeFlowKmPerMin =
    activeLeg.durationSec > 0
      ? activeLeg.km / (activeLeg.durationSec / 60)
      : cfg.walkKmPerTick / cfg.minutesPerTick; // fallback when no road duration
  const effKmPerMin = freeFlowKmPerMin / traffic.factor;
  const speedKmh = Math.round(effKmPerMin * 60);

  // advance along the current leg's road polyline (one leg per tick; arrival pauses)
  const walkKm = resting ? 0 : effKmPerMin * cfg.minutesPerTick;
  const advance = walkKm + rideKm; // a bus ride covers ground even at rest
  let progress = state.progress + advance / legKmVal;
  let arrived = false;
  let movedKm: number;
  if (progress >= 1) {
    arrived = true;
    movedKm = (1 - state.progress) * legKmVal;
    progress = 1;
  } else {
    movedKm = advance;
  }
  totalKm += movedKm;
  // only the walked portion costs energy — the bus ride is free
  if (resting) energy = Math.min(100, energy + cfg.nightRecovery);
  else energy = Math.max(cfg.energyFloor, energy - walkKm * cfg.energyDecayPerKm);

  // ETA to the next city (in-world minutes) and his in-world clock label
  const remainingKm = (1 - progress) * legKmVal;
  const etaMin = resting ? null : arrived ? 0 : effKmPerMin > 0 ? Math.round(remainingKm / effKmPerMin) : null;
  const clock = worldClockLabel(now);

  const pos = positionAlong(activeLeg.polyline, progress);
  const here = cityByName(activeLeg.fromCity) ?? UNKNOWN; // where he set out from
  const heading = cityByName(activeLeg.toCity) ?? UNKNOWN; // where he's going
  const city = arrived ? activeLeg.toCity : state.city || activeLeg.fromCity;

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
  else if (questDone) baseLine = `Made it to ${city} — right in time! ${arrivingLine(heading, seed)}`;
  else if (resting) baseLine = restingLine(here, seed);
  else if (arrived) baseLine = arrivingLine(heading, seed); // arrived at the leg's destination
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
    clock, // in-world time label (Phase 13)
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
    speedKmh,
    traffic: traffic.label,
    etaMin,
  };

  // ---- on arrival, pick the next destination (steered by quest, else proximity+novelty) ----
  let fromCity = activeLeg.fromCity;
  let toCity = activeLeg.toCity;
  let visited = state.visited ?? [];
  let progressOut = progress;
  if (arrived) {
    visited = [...visited, toCity].slice(-20);
    fromCity = toCity;
    toCity = chooseNextDestination(fromCity, {
      votedTarget, // the audience's pick wins (Phase 11)
      questTarget: quest?.targetCity ?? null,
      visited,
      seed: tickCount,
    });
    progressOut = 0;
  }

  return {
    perceive,
    decide,
    act,
    consumed: { energy: pendingEnergy, rideKm },
    next: {
      legIndex: state.legIndex,
      fromCity,
      toCity,
      visited,
      progress: progressOut,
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

const WORLD_EPOCH = new Date(2026, 0, 1, 0, 0, 0, 0).getTime(); // worldClock's base

/** "Day 2 · 14:20" from an in-world Date. */
function worldClockLabel(now: Date): string {
  const day = Math.floor((now.getTime() - WORLD_EPOCH) / 86400000) + 1;
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  return `Day ${day} · ${hh}:${mm}`;
}
