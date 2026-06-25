import { eq, desc, gt } from "drizzle-orm";
import { db } from "../db";
import { worldState, tickEvent, type WorldStateRow, type TickEventRow } from "../db/schema";
import { ROUTE } from "../journey/route";
import type { TickResult } from "./tick";

const SINGLETON = 1;

/** Read the world state, seeding it at the first waypoint on first run. */
export async function getOrInitWorldState(): Promise<WorldStateRow> {
  const existing = await db.select().from(worldState).where(eq(worldState.id, SINGLETON)).limit(1);
  if (existing.length) return existing[0];

  const start = ROUTE[0];
  const [seeded] = await db
    .insert(worldState)
    .values({ id: SINGLETON, lat: start.lat, lon: start.lon, city: start.name })
    .returning();
  return seeded;
}

/** Persist one tick: append the immutable event, advance the mutable state. */
export async function commitTick(result: TickResult, hotMs: number): Promise<TickEventRow> {
  const [event] = await db
    .insert(tickEvent)
    .values({
      kind: "tick",
      hotMs,
      perceive: result.perceive,
      decide: result.decide,
      act: result.act,
    })
    .returning();

  await db
    .update(worldState)
    .set({ ...result.next, updatedAt: new Date() })
    .where(eq(worldState.id, SINGLETON));

  return event;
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

export async function currentState(): Promise<WorldStateRow | null> {
  const rows = await db.select().from(worldState).where(eq(worldState.id, SINGLETON)).limit(1);
  return rows[0] ?? null;
}
