/**
 * The Orchestrator (Phase 17) — a LIGHT ambient director.
 *
 * Phase 15 had a heavy puppeteer that forced bots into rescue/reunion/rivalry arcs by
 * writing quests onto them. That's gone: each character now decides their own life via
 * the navigator (lib/organs/navigator.ts). The world above them only does two things:
 *
 *   1. AMBIENT EVENTS — a festival, a storm, a market day rolls through a city and
 *      *colours the mood* of whoever's there (seedMood). It never commands anyone to
 *      go anywhere; whether a bot stays or leaves is their own decision.
 *   2. NEWCOMERS — fresh characters arrive reliably on a population-target + cadence,
 *      stepping into a current member's city so the existing encounter→dialogue machinery
 *      gives them a real, LLM-voiced arrival moment.
 *
 * The director's mood still drifts and flavours which ambient event fires.
 */
import type { BotRelationshipRow, RelationKind, WorldEvent } from "../db/schema";
import {
  getWorldClock,
  setOrchestratorMood,
  recordScenarioAuthored,
  recordSpawn,
  createBot,
  addRelationship,
} from "./store";
import { seedMood, recordScenarioBeat, getOrInitBotState } from "../brain/store";
import { generateBots } from "./generate";

/** The director's temperaments — each flavours which ambient event it conjures. */
export const ORCHESTRATOR_MOODS = [
  "playful",
  "romantic",
  "dramatic",
  "mischievous",
  "benevolent",
  "restless",
  "melancholy",
] as const;
export type OrchestratorMood = (typeof ORCHESTRATOR_MOODS)[number];

const MOOD_DURATION = 12; // world-ticks a director mood lasts before it drifts

/** Deterministic mood drift from the world tick (no RNG → replayable). */
function moodForTick(tick: number): OrchestratorMood {
  const h = Math.abs(Math.imul(tick, 2654435761)) % ORCHESTRATOR_MOODS.length;
  return ORCHESTRATOR_MOODS[h];
}

export interface OrchestratorBot {
  botId: string;
  name: string;
  city: string;
  lat: number;
  lon: number;
  energy: number;
  needsHelp: boolean;
  hasQuest: boolean;
  tickCount: number; // the bot's own tick counter (for mood seeding)
}

export interface OrchestratorOpts {
  worldTick: number;
  mock?: string | null; // force an ambient event this tick (tests)
  offline?: boolean; // ORCHESTRATOR_OFFLINE — never act
  spawn?: boolean; // MOCK_SPAWN can force/disable a newcomer this tick
  ticksPerDay?: number; // in-world ticks per day (worker-derived from minutesPerTick)
  popTarget?: number; // desired living cast size — newcomers arrive while below this
  maxCast?: number; // hard population cap
  arrivalEveryDays?: number; // min in-world days between arrivals
  ambientEveryDays?: number; // min in-world days between ambient events
}

const DEFAULTS = {
  ticksPerDay: 24,
  popTarget: 7,
  maxCast: 12,
  arrivalEveryDays: 2,
  ambientEveryDays: 1.5,
};
type Cfg = OrchestratorOpts & typeof DEFAULTS;

/** Per-mood ambient flavour — what kind of day it is, and how it colours the mood. */
const AMBIENT_BY_MOOD: Record<string, { kind: string; line: (city: string) => string; mood: string; ticks: number }> = {
  playful: { kind: "festival", line: (c) => `A street festival erupts in ${c} — drums, colour, the smell of frying snacks.`, mood: "delighted", ticks: 4 },
  romantic: { kind: "wedding", line: (c) => `A wedding procession winds through ${c}, all garlands and brass.`, mood: "tender", ticks: 4 },
  dramatic: { kind: "storm", line: (c) => `A sudden storm hammers ${c}; everyone scrambles for cover.`, mood: "weary", ticks: 3 },
  mischievous: { kind: "mischief", line: (c) => `A noisy market scuffle breaks out in ${c} — accusations flying.`, mood: "prickly", ticks: 3 },
  benevolent: { kind: "feast", line: (c) => `A temple in ${c} throws open a free feast for all comers.`, mood: "delighted", ticks: 4 },
  restless: { kind: "caravan", line: (c) => `A caravan of traders and tale-tellers rolls into ${c}.`, mood: "eager", ticks: 4 },
  melancholy: { kind: "rain", line: (c) => `A grey, slow rain settles over ${c}; the streets go quiet.`, mood: "longing", ticks: 4 },
};

/** Relationship kinds a newcomer can strike up with the person they meet. */
const SPAWN_KINDS: RelationKind[] = ["friend", "colleague", "sibling", "friend"];

function relNote(kind: RelationKind, a: string, b: string, city: string): string {
  switch (kind) {
    case "sibling": return `${a} turns out to be ${b}'s long-lost sibling, met by chance in ${city}`;
    case "colleague": return `${a} and ${b} fall in talking shop in ${city}`;
    default: return `${a} and ${b} hit it off on the road in ${city}`;
  }
}

function directorEvent(key: string, text: string): WorldEvent {
  return { signalKey: key, beat: "reaction", text, score: 0.6, effect: {} };
}

/**
 * Advance the world a tick: drift the director's mood, maybe conjure an ambient event,
 * maybe welcome a newcomer. Returns a short log of what changed.
 */
export async function advanceWorld(
  bots: OrchestratorBot[],
  rels: BotRelationshipRow[],
  opts: OrchestratorOpts,
): Promise<{ authored: string | null; retired: number; mood: OrchestratorMood; spawned: string | null }> {
  const cfg: Cfg = { ...DEFAULTS, ...opts };
  const clock = await getWorldClock();

  // ---- the director's mood drifts over time + colours what it conjures ----
  let mood: OrchestratorMood = (clock.mood as OrchestratorMood) ?? "playful";
  if (cfg.worldTick > clock.moodUntil) {
    mood = moodForTick(cfg.worldTick);
    await setOrchestratorMood(mood, cfg.worldTick + MOOD_DURATION);
  }

  let authored: string | null = null;
  if (!opts.offline) authored = await maybeAmbientEvent(bots, mood, cfg, clock.lastScenarioTick);

  const spawned = opts.offline ? null : await maybeSpawn(bots, rels, mood, cfg, clock.lastSpawnTick, opts.spawn);

  return { authored, retired: 0, mood, spawned };
}

/** Roll a festival/storm/market over a city where someone actually is — a mood, not a command. */
async function maybeAmbientEvent(
  bots: OrchestratorBot[],
  mood: OrchestratorMood,
  cfg: Cfg,
  lastTick: number,
): Promise<string | null> {
  if (!bots.length) return null;
  const everyTicks = Math.max(1, Math.round(cfg.ticksPerDay * cfg.ambientEveryDays));
  const due = cfg.mock ? true : cfg.worldTick - lastTick >= everyTicks;
  if (!due) return null;

  // land it where a bot is settled (so it touches someone), deterministically chosen
  const anchor = bots[cfg.worldTick % bots.length];
  const city = anchor.city && anchor.city !== "the road" ? anchor.city : bots[0].city;
  if (!city || city === "the road") return null;

  const flavour = AMBIENT_BY_MOOD[mood] ?? AMBIENT_BY_MOOD.playful;
  const key = `${flavour.kind}:${city}:${cfg.worldTick}`;

  // colour the mood of everyone currently in that city — they decide what to do with it
  const present = bots.filter((b) => b.city === city);
  for (const b of present) await seedMood(b.botId, flavour.mood, b.tickCount + flavour.ticks);

  await recordScenarioBeat({
    botId: present[0]?.botId ?? anchor.botId,
    participants: present.map((b) => b.botId),
    city,
    world: directorEvent(key, flavour.line(city)),
    line: flavour.line(city),
  });
  await recordScenarioAuthored(cfg.worldTick, key);
  return key;
}

/**
 * Welcome a newcomer reliably: while the cast is below its target, a fresh character
 * arrives every ~arrivalEveryDays — no mood gate (mood only flavours the meeting).
 * They step into a current member's city so the encounter→dialogue machinery gives
 * them a real, LLM-voiced arrival next tick.
 */
async function maybeSpawn(
  bots: OrchestratorBot[],
  rels: BotRelationshipRow[],
  mood: OrchestratorMood,
  cfg: Cfg,
  lastSpawnTick: number,
  force?: boolean,
): Promise<string | null> {
  void rels;
  void mood;
  const ticksPerArrival = Math.max(1, Math.round(cfg.ticksPerDay * cfg.arrivalEveryDays));
  const below = bots.length < cfg.popTarget;
  const due = cfg.worldTick - lastSpawnTick >= ticksPerArrival;
  const allow = force === true || (force !== false && below && due && bots.length < cfg.maxCast);
  if (!allow) return null;

  // generate one fresh bot, deterministic from the tick. Re-roll the seed if the
  // display NAME collides with someone already in the world — otherwise the cast ends
  // up with two "Senthil"s and the feed reads "Senthil runs into Senthil" / writes to
  // itself. (Slug is also deduped below as a final guard.)
  const existing = new Set(bots.map((b) => b.botId));
  const existingNames = new Set(bots.map((b) => b.name.toLowerCase()));
  const baseSeed = cfg.worldTick * 7 + 13;
  let gen = generateBots(1, baseSeed)[0];
  for (let attempt = 1; existingNames.has(gen.name.toLowerCase()) && attempt <= 12; attempt++) {
    gen = generateBots(1, baseSeed + attempt * 101)[0];
  }
  let slug = gen.slug;
  let n = 2;
  while (existing.has(slug)) slug = `${gen.slug}${n++}`;

  // arrive in a current member's city (deterministic) so they actually meet someone
  const anchor = bots.length ? bots[cfg.worldTick % bots.length] : null;
  const startCity = anchor?.city && anchor.city !== "the road" ? anchor.city : gen.startCity;

  await createBot({ ...gen, slug, startCity });
  await getOrInitBotState(slug); // seeds a world_state row (with economy) at startCity

  if (anchor) {
    const kind = SPAWN_KINDS[cfg.worldTick % SPAWN_KINDS.length];
    const noteTxt = relNote(kind, gen.name, anchor.name, startCity);
    await addRelationship(slug, anchor.botId, kind, 0.4, noteTxt);
    await addRelationship(anchor.botId, slug, kind, 0.4, noteTxt);
  }

  await recordScenarioBeat({
    botId: slug,
    participants: anchor ? [slug, anchor.botId] : [slug],
    city: startCity,
    world: directorEvent(`newcomer:${slug}`, `A new face, ${gen.name}, arrives in ${startCity}.`),
    line: anchor
      ? `A new face: ${gen.name} steps into ${startCity} and crosses paths with ${anchor.name}.`
      : `A new face: ${gen.name} steps into ${startCity}.`,
  });
  await recordSpawn(cfg.worldTick);
  return slug;
}
