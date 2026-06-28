/**
 * The money side of a human-like life (Phase 17).
 *
 * Every character has a wallet that depletes as they travel and live, and an
 * archetype-shaped ability to earn it back. When funds run low they MUST stop
 * and work their trade before moving on — the engine of the world's ups and downs.
 *
 * The LLM only *chooses* what to do; this module + the hot path *enforce* the
 * money. Numbers are relative "coins", tuned so a merchant is comfortably off and
 * cheap to keep on the road while a monk lives on almost nothing.
 */
import type { BotTraits } from "../db/schema";

export interface EconomyProfile {
  startWallet: number; // coins in pocket at the start
  dailyCost: number; // living cost charged once per in-world day
  incomePerTick: number; // coins earned per tick while WORKING
  workTicks: number; // a typical work shift, in ticks
}

/** Below this many coins, a character must stop and work before continuing a journey. */
export const WORK_THRESHOLD = 25;
/** Work until the wallet holds this many days' worth of living cost (WORK_TARGET = dailyCost × this). */
export const WORK_TARGET_DAYS = 6;

/** Per-archetype money profile. Keys match lib/world/generate.ts archetypes (+ Elango's "wanderer"). */
const PROFILES: Record<string, EconomyProfile> = {
  merchant: { startWallet: 220, dailyCost: 10, incomePerTick: 14, workTicks: 4 },
  teacher: { startWallet: 160, dailyCost: 9, incomePerTick: 10, workTicks: 5 },
  nurse: { startWallet: 150, dailyCost: 9, incomePerTick: 11, workTicks: 5 },
  photographer: { startWallet: 120, dailyCost: 8, incomePerTick: 9, workTicks: 6 },
  fisherman: { startWallet: 90, dailyCost: 6, incomePerTick: 8, workTicks: 6 },
  farmer: { startWallet: 90, dailyCost: 6, incomePerTick: 8, workTicks: 6 },
  performer: { startWallet: 80, dailyCost: 7, incomePerTick: 10, workTicks: 5 },
  musician: { startWallet: 70, dailyCost: 7, incomePerTick: 9, workTicks: 5 },
  student: { startWallet: 60, dailyCost: 6, incomePerTick: 6, workTicks: 7 },
  monk: { startWallet: 40, dailyCost: 3, incomePerTick: 5, workTicks: 6 },
  wanderer: { startWallet: 120, dailyCost: 7, incomePerTick: 9, workTicks: 5 }, // Elango
};

const DEFAULT_PROFILE: EconomyProfile = { startWallet: 100, dailyCost: 7, incomePerTick: 8, workTicks: 5 };

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * The money profile for a character, lightly shaped by personality:
 *  - bold (courageous) souls set off with a bit more in their pocket;
 *  - restless souls earn worse (they bolt before a shift is done).
 */
export function profileFor(archetype: string, traits?: BotTraits): EconomyProfile {
  const base = PROFILES[archetype] ?? DEFAULT_PROFILE;
  if (!traits) return { ...base };
  const startWallet = round1(base.startWallet * (0.8 + 0.4 * traits.courage));
  const incomePerTick = round1(base.incomePerTick * (0.9 + 0.3 * (1 - traits.restlessness)));
  return { ...base, startWallet, incomePerTick };
}

/** How much to bank before heading off again. */
export function workTarget(dailyCost: number): number {
  return round1(dailyCost * WORK_TARGET_DAYS);
}
