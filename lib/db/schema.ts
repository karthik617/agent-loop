/**
 * Drizzle schema — the single source of truth for tables.
 *
 * Phase 1 introduces:
 *  - `tick_event`  : append-only world log (one row per tick/action). Hot fields
 *                    written synchronously; warm/cold organs append later (Phase 3+).
 *  - `world_state` : a single mutable row holding Elango's current position/stats.
 *                    Derivable from the log, but kept explicit so the worker has a
 *                    cheap read-modify-write each tick.
 */
import {
  pgTable,
  bigserial,
  timestamp,
  text,
  jsonb,
  integer,
  doublePrecision,
  real,
} from "drizzle-orm/pg-core";

export const tickEvent = pgTable("tick_event", {
  seq: bigserial("seq", { mode: "number" }).primaryKey(),
  ts: timestamp("ts", { withTimezone: true }).defaultNow().notNull(),
  kind: text("kind").notNull(), // tick | chat | support | world
  hotMs: integer("hot_ms").notNull().default(0), // hot-path compute time (liveness budget)
  perceive: jsonb("perceive").$type<Perceive>().notNull(),
  decide: jsonb("decide").$type<Decide>().notNull(),
  act: jsonb("act").$type<Act>().notNull(),
  // organs append asynchronously (Phase 3+); amendedAt advances on each append
  // so the SSE can push late organ results back to already-emitted events.
  voice: jsonb("voice").$type<Voice>(),
  eyes: jsonb("eyes"),
  hands: jsonb("hands"),
  dreams: jsonb("dreams"),
  amendedAt: timestamp("amended_at", { withTimezone: true }),
});

export const worldState = pgTable("world_state", {
  id: integer("id").primaryKey(), // always 1 (singleton)
  legIndex: integer("leg_index").notNull().default(0), // which route segment
  progress: real("progress").notNull().default(0), // 0..1 along the current leg
  lat: doublePrecision("lat").notNull(),
  lon: doublePrecision("lon").notNull(),
  city: text("city").notNull(),
  mood: text("mood").notNull().default("content"),
  energy: real("energy").notNull().default(100),
  wallet: integer("wallet").notNull().default(0),
  totalKm: real("total_km").notNull().default(0),
  tickCount: integer("tick_count").notNull().default(0),
  startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

// ---- jsonb payload shapes (mirror spec 01's TickEvent) --------------------

export interface Perceive {
  lat: number;
  lon: number;
  city: string;
  partOfDay: string;
  weather: string | null; // real Open-Meteo label (Phase 2)
  tempC: number | null; // real temperature (Phase 2)
  moon: string; // computed moon phase (Phase 2)
  memory: string[]; // recalled facts — populated in Phase 5
  chat?: ChatStimulus; // present on kind="chat" events (Phase 4)
}

/** A viewer message Elango is reacting to. */
export interface ChatStimulus {
  sessionId: string;
  handle: string;
  message: string;
}

export interface Decide {
  mood: string;
  intent: string; // walking | arriving | resting …
  route: string[]; // organs to wake — Phase 1 is hot-only, so []
  spend: number; // budget units — 0 until Phase 8
}

export interface Act {
  movedKm: number;
  energy: number;
  wallet: number;
  storyTemplate: string; // the instant, no-LLM line
}

/** Warm-tier organ result (Phase 3): the LLM-narrated line, attached late. */
export interface Voice {
  text: string;
  model: string;
  ms: number; // generation latency
}

export type WorldStateRow = typeof worldState.$inferSelect;
export type TickEventRow = typeof tickEvent.$inferSelect;
