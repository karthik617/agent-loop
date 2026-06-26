import { eq, desc, gt, isNotNull, sql as dsql } from "drizzle-orm";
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
} from "../db/schema";
import { CITIES, START_CITY } from "../journey/route";
import { chooseNextDestination } from "../journey/destinations";
import type { TickResult } from "./tick";
import { warmupLine } from "./templates";

const SINGLETON = 1;

/** Read the world state, seeding it at the first waypoint on first run. */
export async function getOrInitWorldState(): Promise<WorldStateRow> {
  const existing = await db.select().from(worldState).where(eq(worldState.id, SINGLETON)).limit(1);
  if (existing.length) return existing[0];

  const start = CITIES.find((c) => c.name === START_CITY) ?? CITIES[0];
  const toCity = chooseNextDestination(start.name, { visited: [start.name] });
  const [seeded] = await db
    .insert(worldState)
    .values({
      id: SINGLETON,
      lat: start.lat,
      lon: start.lon,
      city: start.name,
      fromCity: start.name,
      toCity,
      visited: [start.name],
    })
    .returning();
  return seeded;
}

/** Persist one tick: append the immutable event, advance the mutable state. */
export async function commitTick(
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
    .where(eq(worldState.id, SINGLETON));

  return event;
}

/** Atomically queue a viewer gift; the worker folds it in on the next tick. */
export async function addPending(energy: number, rideKm: number): Promise<void> {
  await db
    .update(worldState)
    .set({
      pendingEnergy: dsql`${worldState.pendingEnergy} + ${energy}`,
      pendingRideKm: dsql`${worldState.pendingRideKm} + ${rideKm}`,
    })
    .where(eq(worldState.id, SINGLETON));
}

/**
 * Append a chat event: the viewer's message + an instant (hot) warmup line.
 * Does NOT advance world_state. The real reply attaches later as a voice organ
 * result (Phase 3 mechanism), so it broadcasts to every viewer via the SSE feed.
 */
export async function appendChat(stim: ChatStimulus, memory: string[] = []): Promise<TickEventRow> {
  const state = await currentState();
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
    .values({ kind: "chat", hotMs: 0, perceive, decide, act })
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

export async function recentEvents(limit = 30): Promise<TickEventRow[]> {
  const rows = await db.select().from(tickEvent).orderBy(desc(tickEvent.seq)).limit(limit);
  return rows.reverse(); // chronological for the feed
}

export async function eventsSince(seq: number, limit = 50): Promise<TickEventRow[]> {
  return db
    .select()
    .from(tickEvent)
    .where(gt(tickEvent.seq, seq))
    .orderBy(tickEvent.seq)
    .limit(limit);
}

// ---- "where next?" poll + votes (Phase 11) ------------------------------

/** Open/replace the poll for a decision city, clearing any old votes for it. */
export async function setPoll(poll: Poll): Promise<void> {
  await db.delete(pollVote).where(eq(pollVote.forCity, poll.forCity));
  await db.update(worldState).set({ poll }).where(eq(worldState.id, SINGLETON));
}

/** Update only the poll's pitches (preserve forCity/votes) once the LLM lands. */
export async function enrichPoll(forCity: string, candidates: Poll["candidates"]): Promise<void> {
  const s = await currentState();
  if (!s?.poll || s.poll.forCity !== forCity) return; // poll moved on; drop the late enrichment
  await db
    .update(worldState)
    .set({ poll: { ...s.poll, candidates } })
    .where(eq(worldState.id, SINGLETON));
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

export async function currentState(): Promise<WorldStateRow | null> {
  const rows = await db.select().from(worldState).where(eq(worldState.id, SINGLETON)).limit(1);
  return rows[0] ?? null;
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
