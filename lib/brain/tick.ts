import type {
  Perceive,
  Decide,
  Act,
  WorldStateRow,
  WorldEvent,
  Quest,
  PendingDecision,
  LifeState,
  TransportKey,
} from "../db/schema";
import { cityByName, type Waypoint } from "../journey/route";
import { positionAlong, polylineKm, type LatLon } from "../journey/geo";
import type { Leg } from "../journey/routing";
import { MODES, modeByKey, isTransitLeg, FAST_KMH } from "../journey/transport";
import { WORK_THRESHOLD, workTarget } from "../economy/profiles";
import { trafficAt } from "../journey/traffic";
import { istLabel } from "../time";
import {
  partOfDay,
  walkingLine,
  arrivingLine,
  restingLine,
  transitLine,
  exploringLine,
  workingLine,
  decidingLine,
} from "./templates";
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
  minutesPerTick: number; // in-world minutes advanced each tick (the pace knob; ~60 → 1 tick ≈ 1 in-world hour)
  nightRecovery: number; // energy regained per tick while sleeping (paused walk / night dwell)
  energyFloor: number;
  // long-haul "transit": no-road ocean hops are flown/sailed — fast, restful, pressing on at night.
  transitMaxTicks: number; // cap: cross even the longest leg in ~this many ticks
  // a human-like life (Phase 17): a visit is a real stay. Durations in in-world DAYS.
  settleDays: number; // the "just arrived, getting my bearings" window
  exploreDays: number; // wandering the city before deciding what's next
  restDays: number; // a deliberate rest stop
  workDays: number; // a typical work shift (also bounded by the wallet target)
  exploreEnergyPerTick: number; // wandering tires you a little
  workEnergyPerTick: number; // working tires you more
  restRecoveryPerTick: number; // a restful/night tick in town
}

export const DEFAULT_TICK_CONFIG: TickConfig = {
  minutesPerTick: 60, // 1 tick ≈ 1 in-world hour (lifelike-slow; the worker scales this by SPEED)
  nightRecovery: 22,
  energyFloor: 5,
  transitMaxTicks: 40,
  settleDays: 0.5,
  exploreDays: 1,
  restDays: 0.5,
  workDays: 2,
  exploreEnergyPerTick: 2,
  workEnergyPerTick: 3,
  restRecoveryPerTick: 20,
};

/** Below this energy, the bot is in peril and the audience is asked to help. */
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
    // life FSM + economy/transport (Phase 17)
    | "lifeState"
    | "dwellUntilTick"
    | "currentActivity"
    | "workTicksLeft"
    | "currentMode"
    | "lastTransport"
    | "lastDayBilled"
  >;
  // true on the tick a TRAVELING leg completes (the worker records the arrival/affinity)
  arrived: boolean;
  // true on the tick a DECIDING bot consumed its pending decision (the worker clears it)
  appliedDecision: boolean;
}

/** A bot's voice flavour for the deterministic template lines (Phase 15). */
export interface TickPersona {
  interjection?: string;
}

/**
 * The hot path, as a pure function: perceive → decide → act.
 * No LLM, no I/O — deterministic given (state, now, decision). The worker times this
 * and persists the result; the <200ms liveness budget is trivially met here.
 *
 * Phase 17: a character lives a life. TRAVELING moves along a leg (mode-driven physics
 * + money); arriving begins a real STAY (SETTLING → EXPLORING/RESTING/WORKING) that
 * lingers for in-world days; when the stay ends the bot enters DECIDING and waits for
 * the navigator's LLM choice (carried in state.pendingDecision) to set the next move.
 */
export function runTick(
  state: WorldStateRow,
  now: Date,
  senses: Senses = NO_SENSES,
  beat: WorldEvent | null = null,
  leg?: Leg,
  _votedTarget: string | null = null, // kept for signature compatibility; routing is now the navigator's job
  cfg: TickConfig = DEFAULT_TICK_CONFIG,
  persona: TickPersona | null = null,
): TickResult {
  const part = partOfDay(now.getHours());
  const night = part === "night";
  const tickCount = state.tickCount + 1;
  const seed = tickCount + (state.city?.length ?? 0);
  const interjection = persona?.interjection ?? "machan";
  const ticksPerDay = Math.max(1, Math.round(1440 / cfg.minutesPerTick));
  const dwellTicks = (days: number) => Math.max(1, Math.round(days * ticksPerDay));

  let energy = state.energy;
  let totalKm = state.totalKm;
  let wallet = state.wallet;
  const clock = istLabel(now);

  // viewer support folds in first: coffee/votes restore energy, a bus adds free km
  const pendingEnergy = state.pendingEnergy ?? 0;
  const rideKmAvail = state.pendingRideKm ?? 0;
  energy = Math.min(100, energy + pendingEnergy);

  // ---- living cost: charged once per in-world day, in any state ----
  const inWorldDay = Math.floor((tickCount * cfg.minutesPerTick) / 1440);
  let lastDayBilled = state.lastDayBilled ?? 0;
  if (inWorldDay > lastDayBilled) {
    wallet = Math.max(0, wallet - (state.dailyCost ?? 0));
    lastDayBilled = inWorldDay;
  }

  // ---- carry the life FSM + transport/work state forward ----
  let lifeState: LifeState = (state.lifeState as LifeState) ?? "TRAVELING";
  let dwellUntilTick = state.dwellUntilTick ?? 0;
  let currentActivity = state.currentActivity ?? null;
  let currentMode: TransportKey = (state.currentMode as TransportKey) ?? "walk";
  let lastTransport = state.lastTransport ?? null;
  let workTicksLeft = state.workTicksLeft ?? 0;

  let fromCity = state.fromCity;
  let toCity = state.toCity;
  let visited = state.visited ?? [];
  let progressOut = state.progress;

  const traffic = trafficAt(now.getHours());
  let movedKm = 0;
  let rideKm = 0; // bus km actually consumed (only while travelling)
  let arrived = false;
  let appliedDecision = false;
  let speedKmh = 0;
  let etaMin: number | null = null;
  let actMode: TransportKey = currentMode;
  let actLegCost = 0;
  let pos: LatLon;
  let cityOut: string;
  let intent: string;
  let baseLine: string;

  if (lifeState === "TRAVELING") {
    // ---- moving along a leg toward toCity ----
    const activeLeg = leg ?? defaultLeg(state);
    const legKmVal = Math.max(0.001, activeLeg.km);
    let mode = modeByKey(currentMode);
    const transit = isTransitLeg(legKmVal, activeLeg.source);
    // you can't walk/bus/train across an ocean — force a flight (but a boat is fine)
    if (transit && mode.key !== "flight" && mode.key !== "boat") mode = MODES.flight;
    currentMode = mode.key;
    const isFast = mode.kmh >= FAST_KMH; // flights ignore traffic + the night; boats plod but still cross water
    const pausesAtNight = mode.key === "walk"; // only walkers sleep by the roadside

    const freeFlowKmPerMin = isFast
      ? Math.max(mode.kmh / 60, legKmVal / (cfg.transitMaxTicks * cfg.minutesPerTick))
      : mode.kmh / 60;
    const effKmPerMin = isFast ? freeFlowKmPerMin : freeFlowKmPerMin / traffic.factor;
    speedKmh = Math.round(effKmPerMin * 60);

    const moving = isFast || !(pausesAtNight && night);
    rideKm = rideKmAvail; // a funded bus ride covers ground regardless
    const travelKm = moving ? effKmPerMin * cfg.minutesPerTick : 0;
    const advance = travelKm + rideKm;
    let progress = state.progress + advance / legKmVal;
    if (progress >= 1) {
      arrived = true;
      movedKm = (1 - state.progress) * legKmVal;
      progress = 1;
    } else {
      movedKm = advance;
    }
    totalKm += movedKm;

    // energy: sleeping recovers; fast transit rests you; ground travel drains by mode.
    // Only the self-powered distance (travelKm) tires/charges — a funded bus ride is free.
    if (!moving) energy = Math.min(100, energy + cfg.nightRecovery);
    else if (isFast) energy = Math.min(100, energy + 1);
    else energy = Math.max(cfg.energyFloor, energy - travelKm * mode.energyPerKm);

    // money: pay for the ground you covered yourself this tick (the gifted ride is free)
    const cost = moving ? travelKm * mode.costPerKm : 0;
    wallet = Math.max(0, wallet - cost);
    lastTransport = mode.key;
    actMode = mode.key;
    actLegCost = round(cost);

    const remainingKm = (1 - progress) * legKmVal;
    etaMin = !moving ? null : arrived ? 0 : effKmPerMin > 0 ? Math.round(remainingKm / effKmPerMin) : null;

    const headingWp = cityByName(activeLeg.toCity) ?? UNKNOWN;
    const hereWp = cityByName(activeLeg.fromCity) ?? UNKNOWN;

    if (arrived) {
      // a real arrival → begin a stay; the navigator decides what's next once it elapses
      visited = [...visited, activeLeg.toCity].slice(-20);
      fromCity = activeLeg.toCity;
      toCity = activeLeg.toCity; // parked self-leg until a travel decision lands
      progressOut = 0;
      lifeState = "SETTLING";
      dwellUntilTick = tickCount + dwellTicks(cfg.settleDays + cfg.exploreDays);
      currentActivity = `settling into ${activeLeg.toCity}`;
      cityOut = activeLeg.toCity;
      pos = positionAlong(activeLeg.polyline, 1);
      intent = "arriving";
    } else {
      progressOut = progress;
      pos = positionAlong(activeLeg.polyline, progress);
      cityOut = state.city || activeLeg.fromCity;
      intent = isFast ? "travelling" : pausesAtNight && night ? "resting" : "walking";
      // a human "where am I" — how I travel, where to, and roughly how far along
      const phase = progress < 0.2 ? "just set off" : progress > 0.8 ? "almost there" : "on the way";
      currentActivity = !moving
        ? `resting overnight on the road to ${activeLeg.toCity}`
        : `${mode.label} from ${activeLeg.fromCity} to ${activeLeg.toCity} · ${phase}`;
    }

    // story line for the travelling/arrival tick
    if (beat) baseLine = beat.text;
    else if (arrived) baseLine = arrivingLine(headingWp, seed);
    else if (intent === "travelling") baseLine = transitLine(headingWp, seed);
    else if (intent === "resting") baseLine = restingLine(hereWp, seed);
    else baseLine = walkingLine(part, headingWp, seed, interjection);
  } else {
    // ---- DWELLING in a city: no leg movement; live the stay ----
    const cityWp = cityByName(state.city) ?? { ...UNKNOWN, lat: state.lat, lon: state.lon };
    pos = { lat: cityWp.lat, lon: cityWp.lon };
    cityOut = state.city;
    speedKmh = 0;
    etaMin = null;
    actMode = currentMode;

    // SETTLING is a one-tick threshold into the stay
    if (lifeState === "SETTLING") lifeState = "EXPLORING";

    if (lifeState === "WORKING") {
      if (night) {
        energy = Math.min(100, energy + cfg.restRecoveryPerTick);
      } else {
        wallet += state.incomePerTick ?? 0;
        energy = Math.max(cfg.energyFloor, energy - cfg.workEnergyPerTick);
      }
      workTicksLeft = Math.max(0, dwellUntilTick - tickCount);
      const target = workTarget(state.dailyCost ?? 8);
      if (wallet >= target || (tickCount >= dwellUntilTick && wallet >= WORK_THRESHOLD)) {
        lifeState = "DECIDING";
      }
    } else if (lifeState === "DECIDING") {
      const decision = state.pendingDecision ?? null;
      if (decision && decision.decidedAtTick >= (state.decisionRequestedTick ?? 0)) {
        appliedDecision = true;
        const applied = applyDecision(decision, state.city, wallet, tickCount, cfg, dwellTicks, currentMode);
        lifeState = applied.lifeState;
        dwellUntilTick = applied.dwellUntilTick ?? dwellUntilTick;
        fromCity = applied.fromCity ?? fromCity;
        toCity = applied.toCity ?? toCity;
        progressOut = applied.progressReset ? 0 : progressOut;
        currentMode = applied.currentMode ?? currentMode;
        actMode = currentMode;
        currentActivity = applied.activity;
        if (lifeState === "WORKING") workTicksLeft = dwellTicks(cfg.workDays);
      } else if (night) {
        energy = Math.min(100, energy + cfg.restRecoveryPerTick);
      }
    } else {
      // EXPLORING / RESTING
      if (lifeState === "RESTING" || night) energy = Math.min(100, energy + cfg.restRecoveryPerTick);
      else energy = Math.max(cfg.energyFloor, energy - cfg.exploreEnergyPerTick);
      if (tickCount >= dwellUntilTick) lifeState = "DECIDING";
    }

    // derive intent + activity + line from the (possibly transitioned) life state
    if (lifeState === "TRAVELING") {
      intent = "walking";
    } else if (lifeState === "WORKING") {
      intent = night ? "resting" : "working";
      currentActivity = night ? `resting for the night in ${state.city}` : `working in ${state.city}`;
    } else if (lifeState === "DECIDING") {
      intent = "deciding";
      currentActivity = `deciding where to go next from ${state.city}`;
    } else if (lifeState === "RESTING" || night) {
      intent = "resting";
      currentActivity = night ? `resting for the night in ${state.city}` : `resting in ${state.city}`;
    } else {
      intent = "exploring";
      currentActivity = `exploring ${state.city}`;
    }

    const cityNow = cityByName(cityOut) ?? cityWp;
    if (beat) baseLine = beat.text;
    else if (intent === "working") baseLine = workingLine(cityNow, seed, interjection);
    else if (intent === "deciding") baseLine = decidingLine(cityNow, seed, interjection);
    else if (intent === "resting") baseLine = restingLine(cityNow, seed);
    else if (lifeState === "TRAVELING") baseLine = `Time to move on from ${state.city}. ${currentActivity}.`;
    else baseLine = exploringLine(cityNow, seed, interjection);
  }

  // ---- emergent beat: mood override (a beat colours mood for a while) ----
  let moodFlag = state.moodFlag ?? null;
  let moodUntil = state.moodUntil ?? 0;
  let beatMood: string | null = null;
  if (beat?.effect.mood) {
    beatMood = beat.effect.mood;
    moodFlag = beat.effect.mood;
    moodUntil = tickCount + (beat.effect.moodTicks ?? 4);
  } else if (moodUntil > tickCount && moodFlag) {
    beatMood = moodFlag;
  } else {
    moodFlag = null;
    moodUntil = 0;
  }

  // ---- emergent beat: quest lifecycle (a soft pull the navigator can honour) ----
  let quest: Quest | null = state.quest ?? null;
  let questDone = false;
  if (beat && (beat.effect.questText || (beat.beat === "detour" && beat.effect.targetCity))) {
    quest = {
      text: beat.effect.questText ?? `Drawn toward ${beat.effect.targetCity}`,
      targetCity: beat.effect.targetCity ?? cityOut,
      deadlineTick: beat.effect.questDeadlineTick ?? tickCount + 30,
    };
  } else if (quest) {
    if (arrived && cityOut === quest.targetCity) {
      questDone = true;
      quest = null;
    } else if (tickCount > quest.deadlineTick) {
      quest = null; // missed it
    }
  }
  // a quest fulfilled on arrival gets a little fanfare in the line
  if (questDone && !beat) baseLine = `Made it to ${cityOut} — right in time! ${baseLine}`;

  // ---- stakes: is the bot in peril and in need of the audience? ----
  const needsHelp = (beat?.effect.needsHelp ?? false) || energy < RESCUE_THRESHOLD;
  const peril = beat?.effect.needsHelp
    ? beat.text
    : energy < RESCUE_THRESHOLD
      ? "Running on empty — needs a coffee or a bus, badly."
      : null;

  const hot = senses.weather ? senses.weather.tempC >= 36 : false;
  const normalMood =
    intent === "resting"
      ? "sleepy"
      : arrived
        ? "delighted"
        : energy < 25 || hot
          ? "weary"
          : "content";
  const mood = beatMood ?? (needsHelp ? "desperate" : normalMood);

  // a beat already speaks for itself; don't double up the weather aside
  const aside = beat ? "" : weatherAside(senses.weather);
  const storyTemplate = aside ? `${baseLine} ${aside}` : baseLine;

  const perceive: Perceive = {
    lat: pos.lat,
    lon: pos.lon,
    city: cityOut,
    partOfDay: part,
    weather: senses.weather ? senses.weather.text : null,
    tempC: senses.weather ? round(senses.weather.tempC) : null,
    moon: senses.moon.phase,
    clock,
    whereabouts: currentActivity ?? cityOut, // human "where am I / how am I travelling" for the UI
    memory: [],
  };

  // every tick *wants* a voice (Phase 16); the budget guard spends by the moment
  const moodChanged = mood !== state.mood;
  const route = ["voice"];
  const spend = beat
    ? beat.score
    : needsHelp
      ? 0.7
      : arrived
        ? 0.45
        : appliedDecision
          ? 0.4
          : moodChanged
            ? 0.3
            : 0;

  const decide: Decide = { mood, intent, route, spend };

  const act: Act = {
    movedKm: round(movedKm),
    energy: round(energy),
    wallet: round(wallet),
    storyTemplate,
    speedKmh,
    traffic: traffic.label,
    etaMin,
    mode: actMode,
    legCost: actLegCost,
  };

  return {
    perceive,
    decide,
    act,
    consumed: { energy: pendingEnergy, rideKm },
    arrived,
    appliedDecision,
    next: {
      legIndex: state.legIndex,
      fromCity,
      toCity,
      visited,
      progress: progressOut,
      lat: pos.lat,
      lon: pos.lon,
      city: cityOut,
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
      lifeState,
      dwellUntilTick,
      currentActivity,
      workTicksLeft,
      currentMode,
      lastTransport,
      lastDayBilled,
    },
  };
}

/** Map a navigator decision onto the next life state (pure). Code enforces the money:
 *  a bot too broke to travel is diverted into WORKING regardless of what it "chose". */
function applyDecision(
  d: PendingDecision,
  city: string,
  wallet: number,
  tickCount: number,
  cfg: TickConfig,
  dwellTicks: (days: number) => number,
  currentMode: TransportKey,
): {
  lifeState: LifeState;
  dwellUntilTick?: number;
  fromCity?: string;
  toCity?: string;
  progressReset?: boolean;
  currentMode?: TransportKey;
  activity: string;
} {
  const travelOk = d.action === "travel" && d.targetCity && cityByName(d.targetCity) && d.targetCity !== city;
  if (travelOk) {
    if (wallet < WORK_THRESHOLD) {
      // can't afford to leave — must earn first (the engine of the world's ups and downs)
      return {
        lifeState: "WORKING",
        dwellUntilTick: tickCount + dwellTicks(cfg.workDays),
        activity: `working in ${city} to fund the road ahead`,
      };
    }
    return {
      lifeState: "TRAVELING",
      fromCity: city,
      toCity: d.targetCity!,
      progressReset: true,
      currentMode: d.transport ?? currentMode,
      activity: `setting out for ${d.targetCity}`,
    };
  }
  if (d.action === "work") {
    return {
      lifeState: "WORKING",
      dwellUntilTick: tickCount + dwellTicks(cfg.workDays),
      activity: `working in ${city}`,
    };
  }
  if (d.action === "rest") {
    return {
      lifeState: "RESTING",
      dwellUntilTick: tickCount + dwellTicks(cfg.restDays),
      activity: `resting in ${city}`,
    };
  }
  // stay (or an unusable travel) → linger a while longer
  const ticks = d.stayTicks && d.stayTicks > 0 ? Math.round(d.stayTicks) : dwellTicks(cfg.exploreDays);
  return {
    lifeState: "EXPLORING",
    dwellUntilTick: tickCount + ticks,
    activity: `lingering in ${city}`,
  };
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}
