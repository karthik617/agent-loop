/**
 * World-level data access (Phase 15) — the cast registry, the relationship graph,
 * and the singleton world clock that paces the orchestrator. Per-bot world_state
 * lives in lib/brain/store.ts; this module owns everything *above* a single bot.
 */
import { eq, sql as dsql } from "drizzle-orm";
import { db } from "../db";
import {
  bot,
  botRelationship,
  worldClock,
  encounterState,
  scenario,
  type BotRow,
  type BotRelationshipRow,
  type WorldClockRow,
  type EncounterStateRow,
  type ScenarioRow,
  type ScenarioPayload,
  type BeatRef,
} from "../db/schema";

/** The whole cast (active first), for the roster and the unified view. */
export async function listBots(): Promise<BotRow[]> {
  return db.select().from(bot).orderBy(bot.createdAt);
}

/** Only the bots the worker should tick. */
export async function activeBots(): Promise<BotRow[]> {
  return db.select().from(bot).where(eq(bot.active, true)).orderBy(bot.createdAt);
}

export async function getBot(slug: string): Promise<BotRow | null> {
  const rows = await db.select().from(bot).where(eq(bot.slug, slug)).limit(1);
  return rows[0] ?? null;
}

/** Insert a new bot into the registry (Phase 16 — orchestrator-sponsored newcomers). */
export async function createBot(b: typeof bot.$inferInsert): Promise<void> {
  await db.insert(bot).values(b).onConflictDoNothing();
}

/** Add a relationship edge (one direction). */
export async function addRelationship(
  a: string,
  b: string,
  kind: BotRelationshipRow["kind"],
  bond: number,
  note: string,
): Promise<void> {
  await db.insert(botRelationship).values({ a, b, kind, bond, note }).onConflictDoNothing();
}

/** The full relationship graph (directed edges). */
export async function listRelationships(): Promise<BotRelationshipRow[]> {
  return db.select().from(botRelationship);
}

/** Edges where `slug` is the source — "who this bot relates to". */
export async function relationshipsOf(slug: string): Promise<BotRelationshipRow[]> {
  return db.select().from(botRelationship).where(eq(botRelationship.a, slug));
}

/** Nudge a directed bond by `delta`, clamped to [0,1]. */
export async function adjustBond(a: string, b: string, delta: number): Promise<void> {
  await db
    .update(botRelationship)
    .set({
      bond: dsql`greatest(0, least(1, ${botRelationship.bond} + ${delta}))`,
      updatedAt: new Date(),
    })
    .where(dsql`${botRelationship.a} = ${a} AND ${botRelationship.b} = ${b}`);
}

/** Read the singleton world clock, creating it on first run. */
export async function getWorldClock(): Promise<WorldClockRow> {
  const rows = await db.select().from(worldClock).where(eq(worldClock.id, 1)).limit(1);
  if (rows.length) return rows[0];
  const [seeded] = await db.insert(worldClock).values({ id: 1 }).returning();
  return seeded;
}

/** Advance the world tick by one and return the new value. */
export async function bumpWorldTick(): Promise<number> {
  await getWorldClock(); // ensure the row exists
  const [row] = await db
    .update(worldClock)
    .set({ worldTick: dsql`${worldClock.worldTick} + 1` })
    .where(eq(worldClock.id, 1))
    .returning({ worldTick: worldClock.worldTick });
  return row.worldTick;
}

// ---- encounter dedupe (Phase 15) ----------------------------------------

/** Last-meeting record per canonical pair — so one meeting isn't re-fired each tick. */
export async function getEncounterStates(): Promise<Map<string, EncounterStateRow>> {
  const rows = await db.select().from(encounterState);
  return new Map(rows.map((r) => [r.pair, r]));
}

/** Mark a meeting as fired now (upsert lastTick/city, bump the count). */
export async function recordEncounterFired(pair: string, city: string, worldTick: number): Promise<void> {
  await db
    .insert(encounterState)
    .values({ pair, city, lastTick: worldTick, count: 1 })
    .onConflictDoUpdate({
      target: encounterState.pair,
      set: { city, lastTick: worldTick, count: dsql`${encounterState.count} + 1` },
    });
}

// ---- scenarios + orchestrator pacing (Phase 15) -------------------------

export async function listActiveScenarios(): Promise<ScenarioRow[]> {
  return db.select().from(scenario).where(eq(scenario.status, "active"));
}

export async function insertScenario(s: {
  key: string;
  kind: string;
  participants: string[];
  targetCity?: string | null;
  payload: ScenarioPayload;
  openedTick: number;
  deadlineTick?: number | null;
}): Promise<ScenarioRow> {
  const [row] = await db
    .insert(scenario)
    .values({
      key: s.key,
      kind: s.kind,
      participants: s.participants,
      targetCity: s.targetCity ?? null,
      payload: s.payload,
      openedTick: s.openedTick,
      deadlineTick: s.deadlineTick ?? null,
    })
    .returning();
  return row;
}

export async function setScenarioStatus(id: number, status: string): Promise<void> {
  await db.update(scenario).set({ status, updatedAt: new Date() }).where(eq(scenario.id, id));
}

/** Set the orchestrator's mood (Phase 16) until a given world tick. */
export async function setOrchestratorMood(mood: string, untilTick: number): Promise<void> {
  await getWorldClock();
  await db.update(worldClock).set({ mood, moodUntil: untilTick }).where(eq(worldClock.id, 1));
}

/** Record that a scenario/ambient event fired at `tick` (for orchestrator pacing). */
export async function recordScenarioAuthored(tick: number, key: string): Promise<void> {
  const clock = await getWorldClock();
  const history: BeatRef[] = [...(clock.scenarioHistory ?? []), { key, tick }].slice(-20);
  await db
    .update(worldClock)
    .set({ lastScenarioTick: tick, scenarioHistory: history })
    .where(eq(worldClock.id, 1));
}

/** Record that a newcomer arrived at `tick` — paces reliable arrivals (Phase 17). */
export async function recordSpawn(tick: number): Promise<void> {
  await getWorldClock();
  await db.update(worldClock).set({ lastSpawnTick: tick }).where(eq(worldClock.id, 1));
}
