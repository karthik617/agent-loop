import { eq, and, desc, gt, isNotNull, sql as dsql } from "drizzle-orm";
import { db, sql } from "../db";
import {
  worldState,
  tickEvent,
  pollVote,
  type WorldStateRow,
  type TickEventRow,
  type Voice,
  type Perceive,
  type Decide,
  type Act,
  type ChatStimulus,
  type WorldEvent,
  type BeatRef,
  type Hands,
  type Dreams,
  type Eyes,
  type Poll,
  type Quest,
  type PendingDecision,
} from "../db/schema";
import { CITIES, START_CITY, cityByName } from "../journey/route";
import { istLabel } from "../time";
import { chooseNextDestination } from "../journey/destinations";
import { haversineKm } from "../journey/geo";
import { cheapestAffordable, TRANSIT_KM } from "../journey/transport";
import { profileFor } from "../economy/profiles";
import { bot } from "../db/schema";
import type { TickResult } from "./tick";
import { warmupLine } from "./templates";

/** The fixed anchor bot — every legacy single-bot path defaults to him. */
export const DEFAULT_BOT = "elango";

/**
 * Read a bot's world state, seeding it on first run. Elango's row pre-dates the
 * cast and is returned as-is; a generated bot is seeded at its registered
 * startCity (falling back to the default route start when unknown).
 */
export async function getOrInitBotState(botId: string = DEFAULT_BOT): Promise<WorldStateRow> {
  const existing = await db.select().from(worldState).where(eq(worldState.botId, botId)).limit(1);
  if (existing.length) {
    const row = existing[0];
    // patch a pre-Phase-17 row (no economy yet: income 0 + the migration's default daily cost)
    if (row.incomePerTick === 0 && row.dailyCost === 8) {
      const reg = await db.select().from(bot).where(eq(bot.slug, botId)).limit(1);
      const prof = profileFor(reg[0]?.archetype ?? "wanderer", reg[0]?.traits ?? undefined);
      const [patched] = await db
        .update(worldState)
        .set({
          wallet: row.wallet > 0 ? row.wallet : prof.startWallet,
          dailyCost: prof.dailyCost,
          incomePerTick: prof.incomePerTick,
        })
        .where(eq(worldState.botId, botId))
        .returning();
      return patched;
    }
    return row;
  }

  // seed from the bot registry when present, else the default route start
  const reg = await db.select().from(bot).where(eq(bot.slug, botId)).limit(1);
  const startName = reg[0]?.startCity ?? START_CITY;
  const start = cityByName(startName) ?? CITIES.find((c) => c.name === START_CITY) ?? CITIES[0];
  const toCity = chooseNextDestination(start.name, { visited: [start.name] });
  const prof = profileFor(reg[0]?.archetype ?? "wanderer", reg[0]?.traits ?? undefined);
  // pick a sensible mode for the first leg given the starting purse
  const dest = cityByName(toCity);
  const km = dest ? haversineKm(start, dest) : 0;
  const initialMode = cheapestAffordable(km, km > TRANSIT_KM ? "straight" : "osrm", prof.startWallet).key;
  const [seeded] = await db
    .insert(worldState)
    .values({
      botId,
      lat: start.lat,
      lon: start.lon,
      city: start.name,
      fromCity: start.name,
      toCity,
      visited: [start.name],
      wallet: prof.startWallet,
      dailyCost: prof.dailyCost,
      incomePerTick: prof.incomePerTick,
      currentMode: initialMode,
    })
    .returning();
  return seeded;
}

/** Back-compat alias for the pre-cast singleton accessor. */
export const getOrInitWorldState = () => getOrInitBotState(DEFAULT_BOT);

/** Persist one tick: append the immutable event, advance the mutable state. */
export async function commitTick(
  botId: string,
  result: TickResult,
  hotMs: number,
  pacing?: {
    world?: WorldEvent | null;
    lastBeatTick?: number;
    beatHistory?: BeatRef[];
    hands?: Hands | null; // cold postcard (instant SVG → attached inline)
    dreams?: Dreams | null;
  },
): Promise<TickEventRow> {
  const [event] = await db
    .insert(tickEvent)
    .values({
      kind: pacing?.world ? "world" : "tick",
      botId,
      hotMs,
      perceive: result.perceive,
      decide: result.decide,
      act: result.act,
      world: pacing?.world ?? null,
      hands: pacing?.hands ?? null,
      dreams: pacing?.dreams ?? null,
    })
    .returning();

  // Decrement consumed pending support (not overwrite) so a gift arriving mid-tick
  // isn't clobbered — the increment from /api/support survives to the next tick.
  await db
    .update(worldState)
    .set({
      ...result.next,
      ...(pacing?.lastBeatTick !== undefined ? { lastBeatTick: pacing.lastBeatTick } : {}),
      ...(pacing?.beatHistory !== undefined ? { beatHistory: pacing.beatHistory } : {}),
      pendingEnergy: dsql`${worldState.pendingEnergy} - ${result.consumed.energy}`,
      pendingRideKm: dsql`${worldState.pendingRideKm} - ${result.consumed.rideKm}`,
      updatedAt: new Date(),
    })
    .where(eq(worldState.botId, botId));

  return event;
}

/** Atomically queue a viewer gift; the worker folds it in on the next tick. */
export async function addPending(botId: string, energy: number, rideKm: number): Promise<void> {
  await db
    .update(worldState)
    .set({
      pendingEnergy: dsql`${worldState.pendingEnergy} + ${energy}`,
      pendingRideKm: dsql`${worldState.pendingRideKm} + ${rideKm}`,
    })
    .where(eq(worldState.botId, botId));
}

/**
 * Append a chat event: the viewer's message + an instant (hot) warmup line.
 * Does NOT advance world_state. The real reply attaches later as a voice organ
 * result (Phase 3 mechanism), so it broadcasts to every viewer via the SSE feed.
 */
export async function appendChat(
  botId: string,
  stim: ChatStimulus,
  memory: string[] = [],
): Promise<TickEventRow> {
  const state = await currentState(botId);
  const perceive: Perceive = {
    lat: state?.lat ?? 0,
    lon: state?.lon ?? 0,
    city: state?.city ?? "the road",
    partOfDay: "",
    weather: null,
    tempC: null,
    moon: "",
    memory,
    chat: stim,
  };
  const decide: Decide = {
    mood: state?.mood ?? "content",
    intent: "replying",
    route: ["voice"],
    spend: 0,
  };
  const act: Act = {
    movedKm: 0,
    energy: state?.energy ?? 100,
    wallet: state?.wallet ?? 0,
    storyTemplate: warmupLine(stim.handle, stim.message.length),
  };
  const [event] = await db
    .insert(tickEvent)
    .values({ kind: "chat", botId, hotMs: 0, perceive, decide, act })
    .returning();
  return event;
}

/** Attach the warm-tier voice result to an already-emitted event (organ append). */
export async function attachVoice(seq: number, voice: Voice): Promise<void> {
  await db
    .update(tickEvent)
    .set({ voice, amendedAt: new Date() })
    .where(eq(tickEvent.seq, seq));
}

/** Attach the cold-tier eyes (VLM) observation to an already-emitted event. */
export async function attachEyes(seq: number, eyes: Eyes): Promise<void> {
  await db
    .update(tickEvent)
    .set({ eyes, amendedAt: new Date() })
    .where(eq(tickEvent.seq, seq));
}

/**
 * Record a bot-to-bot meeting as a feed event (Phase 15). The instant template
 * line stands immediately; the LLM exchange attaches later via attachVoice.
 */
export async function recordEncounter(opts: {
  botId: string; // the primary participant (feed grouping)
  participants: string[];
  city: string;
  lat: number;
  lon: number;
  mood: string;
  line: string;
}): Promise<TickEventRow> {
  const perceive: Perceive = {
    lat: opts.lat,
    lon: opts.lon,
    city: opts.city,
    partOfDay: "",
    weather: null,
    tempC: null,
    moon: "",
    clock: istLabel(new Date()),
    memory: [],
  };
  const decide: Decide = { mood: opts.mood, intent: "meeting", route: ["voice"], spend: 0.5 };
  const act: Act = { movedKm: 0, energy: 0, wallet: 0, storyTemplate: opts.line };
  const [event] = await db
    .insert(tickEvent)
    .values({ kind: "encounter", botId: opts.botId, participants: opts.participants, hotMs: 0, perceive, decide, act })
    .returning();
  return event;
}

/** Record a remote message one bot sends another across the world (Phase 16).
 *  Instant template line stands; the LLM body attaches later via attachVoice. */
export async function recordMessage(opts: {
  fromId: string;
  toId: string;
  city: string;
  medium: string;
  line: string;
}): Promise<TickEventRow> {
  const perceive: Perceive = {
    lat: 0,
    lon: 0,
    city: opts.city,
    partOfDay: "",
    weather: null,
    tempC: null,
    moon: "",
    clock: istLabel(new Date()),
    memory: [opts.medium], // carries the medium for the UI
  };
  const decide: Decide = { mood: "", intent: "writing", route: ["voice"], spend: 0.3 };
  const act: Act = { movedKm: 0, energy: 0, wallet: 0, storyTemplate: opts.line };
  const [event] = await db
    .insert(tickEvent)
    .values({ kind: "message", botId: opts.fromId, participants: [opts.fromId, opts.toId], hotMs: 0, perceive, decide, act })
    .returning();
  return event;
}

/** Seed a transient mood beat on a bot (Phase 15 encounter/scenario effect). */
export async function seedMood(botId: string, mood: string, untilTick: number): Promise<void> {
  await db
    .update(worldState)
    .set({ moodFlag: mood, moodUntil: untilTick })
    .where(eq(worldState.botId, botId));
}

/** Set a bot's active quest — the orchestrator steers via the existing quest system. */
export async function setQuest(botId: string, quest: Quest): Promise<void> {
  await db.update(worldState).set({ quest }).where(eq(worldState.botId, botId));
}

// ---- the navigator's life decisions (Phase 17) -------------------------------

/** Store a navigator decision; the hot path applies it on the next DECIDING tick. */
export async function setPendingDecision(botId: string, decision: PendingDecision): Promise<void> {
  await db.update(worldState).set({ pendingDecision: decision }).where(eq(worldState.botId, botId));
}

/** Mark that a decision request is in flight for this bot (so we don't double-enqueue). */
export async function markDecisionRequested(botId: string, tick: number): Promise<void> {
  await db.update(worldState).set({ decisionRequestedTick: tick }).where(eq(worldState.botId, botId));
}

/** Clear the pending decision once the hot path has consumed it. */
export async function clearPendingDecision(botId: string): Promise<void> {
  await db.update(worldState).set({ pendingDecision: null }).where(eq(worldState.botId, botId));
}

/** Announce an orchestrator scenario as a "director" feed beat (Phase 15). */
export async function recordScenarioBeat(opts: {
  botId: string;
  participants: string[];
  city?: string;
  world: WorldEvent;
  line: string;
}): Promise<TickEventRow> {
  const perceive: Perceive = {
    lat: 0,
    lon: 0,
    city: opts.city ?? "",
    partOfDay: "",
    weather: null,
    tempC: null,
    moon: "",
    clock: istLabel(new Date()),
    memory: [],
  };
  const decide: Decide = { mood: "", intent: "scenario", route: [], spend: 0 };
  const act: Act = { movedKm: 0, energy: 0, wallet: 0, storyTemplate: opts.line };
  const [event] = await db
    .insert(tickEvent)
    .values({
      kind: "scenario",
      botId: opts.botId,
      participants: opts.participants,
      hotMs: 0,
      perceive,
      decide,
      act,
      world: opts.world,
    })
    .returning();
  return event;
}

/** Events whose organs were appended after `since` — for the SSE to push late. */
export async function amendmentsSince(since: Date, limit = 50): Promise<TickEventRow[]> {
  return db
    .select()
    .from(tickEvent)
    .where(gt(tickEvent.amendedAt, since))
    .orderBy(tickEvent.amendedAt)
    .limit(limit);
}

/** Most recent amendment time — the SSE's starting cursor. */
export async function latestAmendmentAt(): Promise<Date | null> {
  const rows = await db
    .select({ amendedAt: tickEvent.amendedAt })
    .from(tickEvent)
    .where(isNotNull(tickEvent.amendedAt))
    .orderBy(desc(tickEvent.amendedAt))
    .limit(1);
  return rows[0]?.amendedAt ?? null;
}

export async function recentEvents(limit = 30, botId?: string): Promise<TickEventRow[]> {
  const rows = await db
    .select()
    .from(tickEvent)
    .where(botId ? eq(tickEvent.botId, botId) : undefined)
    .orderBy(desc(tickEvent.seq))
    .limit(limit);
  return rows.reverse(); // chronological for the feed
}

export async function eventsSince(seq: number, limit = 50, botId?: string): Promise<TickEventRow[]> {
  return db
    .select()
    .from(tickEvent)
    .where(botId ? and(gt(tickEvent.seq, seq), eq(tickEvent.botId, botId)) : gt(tickEvent.seq, seq))
    .orderBy(tickEvent.seq)
    .limit(limit);
}

/** Events since a wall-clock time — the source for the "while you were away" digest
 *  (Phase 21). Returns all bots' rows (the caller scopes to the followed character,
 *  who may appear as a participant in encounters/messages, not just as botId). */
export async function eventsSinceTime(since: Date, limit = 300): Promise<TickEventRow[]> {
  return db
    .select()
    .from(tickEvent)
    .where(gt(tickEvent.ts, since))
    .orderBy(tickEvent.seq)
    .limit(limit);
}

/** Store a character's standing belief from the nightly reflection pass (Phase 23). */
export async function setBelief(botId: string, belief: string, day: number): Promise<void> {
  await db.update(worldState).set({ belief, beliefDay: day }).where(eq(worldState.botId, botId));
}

// ---- "where next?" poll + votes (Phase 11) ------------------------------

/** Open/replace the poll for a decision city, clearing any old votes for it. */
export async function setPoll(botId: string, poll: Poll): Promise<void> {
  await db.delete(pollVote).where(eq(pollVote.forCity, poll.forCity));
  await db.update(worldState).set({ poll }).where(eq(worldState.botId, botId));
}

/** Update only the poll's pitches (preserve forCity/votes) once the LLM lands. */
export async function enrichPoll(
  botId: string,
  forCity: string,
  candidates: Poll["candidates"],
): Promise<void> {
  const s = await currentState(botId);
  if (!s?.poll || s.poll.forCity !== forCity) return; // poll moved on; drop the late enrichment
  await db
    .update(worldState)
    .set({ poll: { ...s.poll, candidates } })
    .where(eq(worldState.botId, botId));
}

export async function addVote(forCity: string, city: string, sessionId: string): Promise<void> {
  await db.insert(pollVote).values({ forCity, city, sessionId });
}

/** Vote tallies for a decision city, highest first. */
export async function tally(forCity: string): Promise<{ city: string; votes: number }[]> {
  const rows = (await sql`
    SELECT city, count(*)::int AS votes
    FROM poll_vote WHERE for_city = ${forCity}
    GROUP BY city ORDER BY votes DESC
  `) as unknown as { city: string; votes: number }[];
  return rows;
}

/** The destination currently winning the vote for `forCity`, or null. */
export async function topVote(forCity: string): Promise<string | null> {
  const t = await tally(forCity);
  return t.length && t[0].votes > 0 ? t[0].city : null;
}

export async function currentState(botId: string = DEFAULT_BOT): Promise<WorldStateRow | null> {
  const rows = await db.select().from(worldState).where(eq(worldState.botId, botId)).limit(1);
  return rows[0] ?? null;
}

/** Every bot's current state — for the unified world view (Phase 15). */
export async function allStates(): Promise<WorldStateRow[]> {
  return db.select().from(worldState);
}

/** A viewer's recent messages (chronological) — for nightly profile refresh. */
export async function chatMessagesOf(sessionId: string, limit = 8): Promise<string[]> {
  const rows = (await sql`
    SELECT perceive->'chat'->>'message' AS m
    FROM tick_event
    WHERE kind = 'chat' AND perceive->'chat'->>'sessionId' = ${sessionId}
    ORDER BY seq DESC
    LIMIT ${limit}
  `) as unknown as { m: string | null }[];
  return rows
    .map((r) => r.m)
    .filter((m): m is string => !!m)
    .reverse();
}
