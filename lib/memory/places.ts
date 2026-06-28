/**
 * Per-bot place memory (Phase 17).
 *
 * A human only goes back to a place they genuinely loved; otherwise they crave
 * somewhere new. We track an `affinity` (0..1) per (bot, city), updated after each
 * stay from how the stay actually went — the mood it left them in, whether
 * something good happened there, and whether they were broke and miserable.
 *
 * The navigator LLM reads this to reason "I loved Lisbon, I'd go back" vs
 * "somewhere new this time"; the deterministic fallback uses it to exclude
 * lukewarm revisits outright.
 */
import { eq, sql as dsql } from "drizzle-orm";
import { db } from "../db";
import { placeAffinity, type PlaceAffinityRow } from "../db/schema";
import { clamp01 } from "../journey/geo";

/** Affinity at or above this = a place worth returning to. */
export const REVISIT_THRESHOLD = 0.7;

/** How a mood reads as valence (-1 sour … +1 joyful) when scoring a stay. */
export const MOOD_VALENCE: Record<string, number> = {
  delighted: 1,
  tender: 0.6,
  eager: 0.5,
  content: 0.3,
  determined: 0.3,
  longing: 0.1,
  restless: -0.1,
  sleepy: -0.1,
  weary: -0.3,
  prickly: -0.4,
  desperate: -0.7,
};

export function moodValence(mood: string): number {
  return MOOD_VALENCE[mood] ?? 0;
}

/**
 * Score a just-finished stay (0..1). Good moods, a memorable event, and being
 * comfortably solvent lift it; misery and an empty wallet drag it down.
 */
export function computeStayScore(opts: {
  mood: string;
  wallet: number;
  brokeAt?: number;
  eventScore?: number | null;
}): number {
  const moodScore = moodValence(opts.mood);
  const eventBonus = opts.eventScore != null ? Math.max(-0.3, Math.min(0.4, opts.eventScore - 0.5)) : 0;
  const moneyBonus = opts.wallet > (opts.brokeAt ?? 25) ? 0.1 : -0.1;
  return clamp01(0.5 + 0.4 * moodScore + eventBonus + moneyBonus);
}

/** All of a bot's place feelings, keyed by city. */
export async function getAffinities(botId: string): Promise<Record<string, PlaceAffinityRow>> {
  const rows = await db.select().from(placeAffinity).where(eq(placeAffinity.botId, botId));
  const out: Record<string, PlaceAffinityRow> = {};
  for (const r of rows) out[r.city] = r;
  return out;
}

/**
 * Fold a completed stay into the bot's feeling about a city. First visit sets the
 * affinity to the stay score; later visits blend it in (EMA) so repeat impressions
 * accumulate but don't whiplash.
 */
export async function upsertAffinity(opts: {
  botId: string;
  city: string;
  stayScore: number;
  worldTick: number;
  memory?: string | null;
}): Promise<void> {
  await db
    .insert(placeAffinity)
    .values({
      botId: opts.botId,
      city: opts.city,
      affinity: opts.stayScore,
      visitCount: 1,
      lastVisitTick: opts.worldTick,
      memory: opts.memory ?? null,
    })
    .onConflictDoUpdate({
      target: [placeAffinity.botId, placeAffinity.city],
      set: {
        affinity: dsql`${placeAffinity.affinity} * 0.7 + ${opts.stayScore} * 0.3`,
        visitCount: dsql`${placeAffinity.visitCount} + 1`,
        lastVisitTick: opts.worldTick,
        memory: opts.memory ?? dsql`${placeAffinity.memory}`,
        updatedAt: new Date(),
      },
    });
}
