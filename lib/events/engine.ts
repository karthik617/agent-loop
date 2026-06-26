/**
 * Emergent events (spec 03): ingest real signals → score them for story potential
 * → drop repeats / raise the bar (pacing) → the Director picks AT MOST ONE beat.
 *
 *   storyScore = relevance × novelty × salience × shareability
 *
 * The whole point is pacing: most ticks stay quiet. A beat only fires when its
 * score clears a threshold that RISES right after each beat and relaxes during
 * calm — so peaks land and never pile up.
 */
import type { WeatherObs } from "../perceive/weather";
import type { Beat, BeatRef, WorldEvent, WorldStateRow } from "../db/schema";
import { nearestUpcoming } from "./almanac";

export interface Signal {
  source: string;
  key: string; // stable id for novelty/cooldown (e.g. "weather:thunderstorm")
  beat: Beat;
  text: string;
  relevance: number; // 0..1 — how relevant here/now
  salience: number; // 0..1 — intrinsic importance
  shareability: number; // 0..1 — how screenshot-worthy
  effect: WorldEvent["effect"];
}

export interface GatherCtx {
  state: WorldStateRow;
  tick: number;
  weather: WeatherObs | null;
  inWorldDate: Date;
  nextCity: { name: string; note: string };
  ticksPerDay: number;
  mock?: string; // MOCK_SIGNAL — forces one beat type, for tests/demos
}

// ---- pacing knobs --------------------------------------------------------
const BASE_THRESHOLD = 0.18;
const COOLDOWN_BONUS = 0.5; // how much the bar jumps right after a beat
const COOLDOWN_TICKS = 6; // …and over how many ticks it relaxes
const NOVELTY_WINDOW = 10; // a repeated signal stays "stale" for this many ticks
const QUEST_WINDOW_DAYS = 6; // a festival within this many days becomes a quest

/** Threshold a score must clear this tick — elevated just after the last beat. */
export function threshold(tick: number, lastBeatTick: number): number {
  const since = tick - lastBeatTick;
  return BASE_THRESHOLD + COOLDOWN_BONUS * Math.max(0, 1 - since / COOLDOWN_TICKS);
}

/** Novelty 0..1: a signal seen recently is stale and ramps back over the window. */
export function novelty(history: BeatRef[], key: string, tick: number): number {
  const last = history.filter((h) => h.key === key).reduce((m, h) => Math.max(m, h.tick), -Infinity);
  if (!Number.isFinite(last)) return 1;
  const since = tick - last;
  return since >= NOVELTY_WINDOW ? 1 : Math.max(0.05, since / NOVELTY_WINDOW);
}

export function storyScore(sig: Signal, nov: number): number {
  return sig.relevance * nov * sig.salience * sig.shareability;
}

// ---- signal sources ------------------------------------------------------

function weatherSignal(ctx: GatherCtx): Signal | null {
  const w = ctx.weather;
  if (!w || !w.notable) return null;
  const dusk = ctx.state && (timeRiskAtNight(ctx) || false);

  if (w.code >= 95) {
    // a thunderstorm at dusk with low energy is a STAKES moment (needs the crowd)
    if (dusk && ctx.state.energy < 35) {
      return {
        source: "weather",
        key: "weather:storm-stakes",
        beat: "stakes",
        text: "Caught in a thunderstorm at dusk with no shelter and fading energy — Elango needs help.",
        relevance: 1,
        salience: 0.95,
        shareability: 0.98,
        effect: { needsHelp: true, mood: "anxious", moodTicks: 3 },
      };
    }
    return {
      source: "weather",
      key: "weather:thunderstorm",
      beat: "mood",
      text: "Thunder splits the sky — Elango stands grinning, drenched and alive.",
      relevance: 1,
      salience: 0.9,
      shareability: 0.95,
      effect: { mood: "exhilarated", moodTicks: 4 },
    };
  }
  if (w.code >= 61 && w.code <= 82) {
    return {
      source: "weather",
      key: "weather:rain",
      beat: "reaction",
      text: `The rain comes down in sheets near ${ctx.state.city}. Aiyo, soaked again, machan.`,
      relevance: 0.85,
      salience: 0.6,
      shareability: 0.6,
      effect: {},
    };
  }
  if (w.tempC >= 37) {
    return {
      source: "weather",
      key: "weather:heat",
      beat: "mood",
      text: `${Math.round(w.tempC)}°C and the road shimmers — every step is an effort.`,
      relevance: 0.8,
      salience: 0.7,
      shareability: 0.6,
      effect: { mood: "weary", moodTicks: 4 },
    };
  }
  if (w.code === 45 || w.code === 48) {
    return {
      source: "weather",
      key: "weather:fog",
      beat: "reaction",
      text: "Thick fog swallows the road — Elango walks half-blind through the white.",
      relevance: 0.7,
      salience: 0.5,
      shareability: 0.55,
      effect: {},
    };
  }
  return null;
}

function timeRiskAtNight(ctx: GatherCtx): boolean {
  const h = ctx.inWorldDate.getHours();
  return h >= 18 || h < 5;
}

function festivalSignal(ctx: GatherCtx): Signal | null {
  const up = nearestUpcoming(ctx.inWorldDate, QUEST_WINDOW_DAYS);
  if (!up) return null;
  const { fest, daysUntil } = up;
  if (fest.city === ctx.state.city && daysUntil === 0) {
    return {
      source: "festival",
      key: `festival:${fest.name}:here`,
      beat: "mood",
      text: `It's ${fest.name} in ${fest.city} — ${fest.note}. The whole town is alive!`,
      relevance: 1,
      salience: 0.85,
      shareability: 0.9,
      effect: { mood: "delighted", moodTicks: 4 },
    };
  }
  return {
    source: "festival",
    key: `festival:${fest.name}`,
    beat: "quest",
    text: `${fest.name} is ${daysUntil} day${daysUntil === 1 ? "" : "s"} away in ${fest.city} — can I make it in time?`,
    relevance: 0.9,
    salience: 0.8,
    shareability: 0.85,
    effect: {
      questText: `Reach ${fest.city} for ${fest.name}`,
      targetCity: fest.city,
      questDeadlineTick: ctx.tick + Math.max(1, daysUntil) * ctx.ticksPerDay,
    },
  };
}

function landmarkSignal(ctx: GatherCtx): Signal | null {
  const { name, note } = ctx.nextCity;
  if (!note) return null;
  return {
    source: "place",
    key: `landmark:${name}`,
    beat: "detour",
    text: `They say ${name} has ${note} — worth leaning the road that way.`,
    relevance: 0.7,
    salience: 0.55,
    shareability: 0.55,
    effect: { targetCity: name },
  };
}

function mockSignal(ctx: GatherCtx): Signal | null {
  switch (ctx.mock) {
    case "mood":
      return {
        source: "mock",
        key: "mock:mood",
        beat: "mood",
        text: "The first monsoon rain hammers the tin roofs — Elango whoops and spins in it.",
        relevance: 1,
        salience: 0.9,
        shareability: 0.95,
        effect: { mood: "exhilarated", moodTicks: 4 },
      };
    case "quest":
      return {
        source: "mock",
        key: "mock:quest",
        beat: "quest",
        text: "Pongal is just days away — can he reach Madurai in time?",
        relevance: 0.95,
        salience: 0.85,
        shareability: 0.85,
        effect: { questText: "Reach Madurai for Pongal", targetCity: "Madurai", questDeadlineTick: ctx.tick + 5 },
      };
    case "stakes":
      return {
        source: "mock",
        key: "mock:stakes",
        beat: "stakes",
        text: "Stranded by a flooded culvert at dusk, energy bleeding away — Elango needs the crowd.",
        relevance: 1,
        salience: 0.95,
        shareability: 0.98,
        effect: { needsHelp: true, mood: "anxious", moodTicks: 3 },
      };
    default:
      return null;
  }
}

/** Collect candidate signals for this tick. MOCK_SIGNAL is exclusive (tests). */
export function gatherSignals(ctx: GatherCtx): Signal[] {
  if (ctx.mock) {
    const m = mockSignal(ctx);
    return m ? [m] : [];
  }
  return [weatherSignal(ctx), festivalSignal(ctx), landmarkSignal(ctx)].filter(
    (s): s is Signal => s !== null,
  );
}

export interface BeatChoice {
  event: WorldEvent | null;
  lastBeatTick: number;
  beatHistory: BeatRef[];
}

/**
 * The Director: score every candidate, keep those above the (rising) threshold,
 * and act on at most one — the highest. Returns the updated pacing state.
 */
export function chooseBeat(signals: Signal[], state: WorldStateRow, tick: number): BeatChoice {
  const history = state.beatHistory ?? [];
  const bar = threshold(tick, state.lastBeatTick);

  let best: { sig: Signal; score: number } | null = null;
  for (const sig of signals) {
    const score = storyScore(sig, novelty(history, sig.key, tick));
    if (score > bar && (!best || score > best.score)) best = { sig, score };
  }

  if (!best) {
    return { event: null, lastBeatTick: state.lastBeatTick, beatHistory: history };
  }

  const event: WorldEvent = {
    signalKey: best.sig.key,
    beat: best.sig.beat,
    text: best.sig.text,
    score: Math.round(best.score * 1000) / 1000,
    effect: best.sig.effect,
  };
  const beatHistory = [...history, { key: best.sig.key, tick }].slice(-20);
  return { event, lastBeatTick: tick, beatHistory };
}
