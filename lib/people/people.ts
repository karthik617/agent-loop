import { eq, lt, gte } from "drizzle-orm";
import { db } from "../db";
import { person, ZERO_DEEDS, type Deeds, type PersonRow } from "../db/schema";

export const BOND_ORDER = ["newcomer", "friend", "regular", "patron", "legend"] as const;
export type Bond = (typeof BOND_ORDER)[number];

const MISS_THRESHOLD_MS = Number(process.env.MISS_THRESHOLD_MS ?? 2 * 24 * 60 * 60 * 1000);
const DECAY_THRESHOLD_MS = Number(process.env.DECAY_THRESHOLD_MS ?? 7 * 24 * 60 * 60 * 1000);

/** Bond level earned from what a viewer has done (funding weighs heaviest). */
export function computeBond(deeds: Deeds): Bond {
  const funded = deeds.coffees + deeds.buses;
  const score = deeds.chats + deeds.votes + funded * 4;
  if (funded >= 3 || score >= 30) return "legend";
  if (funded >= 1 || score >= 12) return "patron";
  if (score >= 6) return "regular";
  if (score >= 2) return "friend";
  return "newcomer";
}

export function downgrade(bond: string): Bond {
  const i = BOND_ORDER.indexOf(bond as Bond);
  return BOND_ORDER[Math.max(0, i - 1)];
}

export async function getPerson(sessionId: string): Promise<PersonRow | null> {
  const rows = await db.select().from(person).where(eq(person.sessionId, sessionId)).limit(1);
  return rows[0] ?? null;
}

/**
 * Record a chat from a viewer. Creates the profile on first contact, otherwise
 * bumps their chat count, refreshes the handle and last_seen, and recomputes the
 * bond. `returning` is true when they've been away long enough for an "I missed
 * you" — the re-engagement hook.
 */
export async function recordChat(
  sessionId: string,
  handle: string,
): Promise<{ person: PersonRow; returning: boolean }> {
  const existing = await getPerson(sessionId);
  const now = new Date();

  if (!existing) {
    const deeds: Deeds = { ...ZERO_DEEDS, chats: 1 };
    const [created] = await db
      .insert(person)
      .values({ sessionId, handle, deeds, bond: computeBond(deeds) })
      .returning();
    return { person: created, returning: false };
  }

  const returning = now.getTime() - new Date(existing.lastSeen).getTime() > MISS_THRESHOLD_MS;
  const deeds: Deeds = { ...existing.deeds, chats: existing.deeds.chats + 1 };
  const [updated] = await db
    .update(person)
    .set({ handle, deeds, bond: computeBond(deeds), lastSeen: now, updatedAt: now })
    .where(eq(person.sessionId, sessionId))
    .returning();
  return { person: updated, returning };
}

/** Record a deed (coffee/bus/vote) from a viewer; upserts the profile + bond. */
export async function recordDeed(
  sessionId: string,
  handle: string,
  kind: keyof Deeds,
): Promise<PersonRow> {
  const existing = await getPerson(sessionId);
  const now = new Date();
  if (!existing) {
    const deeds: Deeds = { ...ZERO_DEEDS, [kind]: 1 };
    const [created] = await db
      .insert(person)
      .values({ sessionId, handle, deeds, bond: computeBond(deeds) })
      .returning();
    return created;
  }
  const deeds: Deeds = { ...existing.deeds, [kind]: existing.deeds[kind] + 1 };
  const [updated] = await db
    .update(person)
    .set({ handle, deeds, bond: computeBond(deeds), lastSeen: now, updatedAt: now })
    .where(eq(person.sessionId, sessionId))
    .returning();
  return updated;
}

/** Decay bonds for viewers who've gone quiet. Returns how many faded. */
export async function decayBonds(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - DECAY_THRESHOLD_MS);
  const stale = await db.select().from(person).where(lt(person.lastSeen, cutoff));
  let faded = 0;
  for (const p of stale) {
    const next = downgrade(p.bond);
    if (next !== p.bond) {
      await db.update(person).set({ bond: next, updatedAt: now }).where(eq(person.sessionId, p.sessionId));
      faded += 1;
    }
  }
  return faded;
}

/** People active since `since` — candidates for a nightly summary refresh. */
export async function activePeopleSince(since: Date): Promise<PersonRow[]> {
  return db.select().from(person).where(gte(person.lastSeen, since));
}

export async function setSummary(sessionId: string, summary: string): Promise<void> {
  await db.update(person).set({ summary, updatedAt: new Date() }).where(eq(person.sessionId, sessionId));
}

/**
 * Adopt a character to follow + (optionally) give them a private nickname (Phase 21).
 * Upserts the profile so following works even before the viewer has chatted. Does NOT
 * touch last_seen — that would erase the "while you were away" window.
 */
export async function setFollow(
  sessionId: string,
  handle: string,
  followsBotId: string,
  nickname?: string | null,
): Promise<PersonRow> {
  const existing = await getPerson(sessionId);
  const now = new Date();
  if (!existing) {
    const [created] = await db
      .insert(person)
      .values({ sessionId, handle, deeds: ZERO_DEEDS, bond: computeBond(ZERO_DEEDS), followsBotId, nickname: nickname ?? null })
      .returning();
    return created;
  }
  const [updated] = await db
    .update(person)
    .set({
      followsBotId,
      nickname: nickname ?? existing.nickname,
      handle: handle || existing.handle,
      updatedAt: now,
    })
    .where(eq(person.sessionId, sessionId))
    .returning();
  return updated;
}
