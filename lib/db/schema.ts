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
  boolean,
  vector,
  index,
} from "drizzle-orm/pg-core";

export const EMBED_DIM = 768; // nomic-embed-text

export const tickEvent = pgTable(
  "tick_event",
  {
    seq: bigserial("seq", { mode: "number" }).primaryKey(),
    ts: timestamp("ts", { withTimezone: true }).defaultNow().notNull(),
    kind: text("kind").notNull(), // tick | chat | support | world | encounter (Phase 15)
    // which bot this event belongs to (Phase 15). Defaults to 'elango' so every
    // pre-cast row stays valid and the legacy single-bot feed is unchanged.
    botId: text("bot_id").notNull().default("elango"),
    hotMs: integer("hot_ms").notNull().default(0), // hot-path compute time (liveness budget)
    perceive: jsonb("perceive").$type<Perceive>().notNull(),
    decide: jsonb("decide").$type<Decide>().notNull(),
    act: jsonb("act").$type<Act>().notNull(),
    // organs append asynchronously (Phase 3+); amendedAt advances on each append
    // so the SSE can push late organ results back to already-emitted events.
    voice: jsonb("voice").$type<Voice>(),
    eyes: jsonb("eyes").$type<Eyes>(), // cold: VLM observation (Phase 9, off on CPU by default)
    hands: jsonb("hands").$type<Hands>(), // cold: a postcard at milestones (Phase 9)
    dreams: jsonb("dreams").$type<Dreams>(), // cold++: video reel (skipped on CPU)
    world: jsonb("world").$type<WorldEvent>(), // the emergent beat that fired this tick (Phase 7)
    // the bot slugs taking part in a meeting (Phase 15), set on kind="encounter".
    participants: jsonb("participants").$type<string[]>(),
    amendedAt: timestamp("amended_at", { withTimezone: true }),
  },
  (t) => [index("tick_event_bot_seq_idx").on(t.botId, t.seq)],
);

export const worldState = pgTable("world_state", {
  id: integer("id").primaryKey(), // always 1 (singleton)
  legIndex: integer("leg_index").notNull().default(0), // legacy (pre-Phase 10), unused
  // dynamic path (Phase 10): the current leg is fromCity → toCity along OSM geometry
  fromCity: text("from_city").notNull().default("Chennai"),
  toCity: text("to_city").notNull().default("Mahabalipuram"),
  visited: jsonb("visited").$type<string[]>().notNull().default([]),
  progress: real("progress").notNull().default(0), // 0..1 along the current leg
  lat: doublePrecision("lat").notNull(),
  lon: doublePrecision("lon").notNull(),
  city: text("city").notNull(),
  mood: text("mood").notNull().default("content"),
  energy: real("energy").notNull().default(100),
  wallet: integer("wallet").notNull().default(0),
  totalKm: real("total_km").notNull().default(0),
  tickCount: integer("tick_count").notNull().default(0),
  // emergent-events pacing + state (Phase 7)
  moodFlag: text("mood_flag"), // beat-imposed mood, while active
  moodUntil: integer("mood_until").notNull().default(0), // tick the mood beat expires
  lastBeatTick: integer("last_beat_tick").notNull().default(0),
  beatHistory: jsonb("beat_history").$type<BeatRef[]>().notNull().default([]),
  quest: jsonb("quest").$type<Quest>(),
  // support loop (Phase 8): viewer gifts apply as pending deltas, folded next tick
  pendingEnergy: real("pending_energy").notNull().default(0), // coffee/votes
  pendingRideKm: real("pending_ride_km").notNull().default(0), // a funded bus ride
  needsHelp: boolean("needs_help").notNull().default(false),
  peril: text("peril"), // why he needs help, when he does
  poll: jsonb("poll").$type<Poll>(), // open "where next?" poll for the city he's heading to (Phase 11)
  startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * Distilled knowledge (spec 02). One row per fact, with an embedding for recall.
 * Phase 5 writes place facts as Elango travels; Phase 6's sleep pass consolidates
 * episodes into more of these and decays salience.
 */
export const semanticFact = pgTable(
  "semantic_fact",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    subject: text("subject").notNull(), // place | self | topic | person
    text: text("text").notNull(),
    salience: real("salience").notNull().default(0.5),
    embedding: vector("embedding", { dimensions: EMBED_DIM }).notNull(),
    sourceSeq: integer("source_seq"), // the tick_event it came from, if any
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("semantic_fact_emb_idx").using("hnsw", t.embedding.op("vector_cosine_ops"))],
);

export type SemanticFactRow = typeof semanticFact.$inferSelect;

/** What a viewer has done for Elango (spec 02). Funding lands in Phase 8. */
export interface Deeds {
  chats: number;
  votes: number;
  coffees: number;
  buses: number;
}

export const ZERO_DEEDS: Deeds = { chats: 0, votes: 0, coffees: 0, buses: 0 };

/** One row per viewer — the relationship model (spec 02). Keyed by session. */
export const person = pgTable("person", {
  sessionId: text("session_id").primaryKey(),
  handle: text("handle").notNull(),
  bond: text("bond").notNull().default("newcomer"), // newcomer|friend|regular|patron|legend
  deeds: jsonb("deeds").$type<Deeds>().notNull(),
  summary: text("summary").notNull().default(""), // nightly-refreshed
  firstSeen: timestamp("first_seen", { withTimezone: true }).defaultNow().notNull(),
  lastSeen: timestamp("last_seen", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export type PersonRow = typeof person.$inferSelect;

/** The by-product of the sleep pass: a shareable daily recap. */
export const diary = pgTable("diary", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  day: text("day").notNull(), // in-world day label
  text: text("text").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export type DiaryRow = typeof diary.$inferSelect;

/** Cached OSM road geometry for a city→city leg (Phase 10). Fetched once. */
export const legGeometry = pgTable("leg_geometry", {
  id: text("id").primaryKey(), // `${fromCity}→${toCity}`
  fromCity: text("from_city").notNull(),
  toCity: text("to_city").notNull(),
  polyline: jsonb("polyline").$type<[number, number][]>().notNull(), // [lon,lat] pairs
  km: real("km").notNull(),
  durationSec: real("duration_sec").notNull().default(0), // free-flow drive time (Phase 13)
  source: text("source").notNull(), // "osrm" | "straight"
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export type LegGeometryRow = typeof legGeometry.$inferSelect;

/** Cached real photo of a place (Wikipedia), so the Eyes organ sees something real (Phase 12). */
export const placePhoto = pgTable("place_photo", {
  city: text("city").primaryKey(),
  url: text("url").notNull(),
  credit: text("credit").notNull(),
  pageUrl: text("page_url"),
  source: text("source").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export type PlacePhotoRow = typeof placePhoto.$inferSelect;

// ---- jsonb payload shapes (mirror spec 01's TickEvent) --------------------

export interface Perceive {
  lat: number;
  lon: number;
  city: string;
  partOfDay: string;
  weather: string | null; // real Open-Meteo label (Phase 2)
  tempC: number | null; // real temperature (Phase 2)
  moon: string; // computed moon phase (Phase 2)
  clock?: string; // in-world time label, e.g. "Day 2 · 14:20" (Phase 13)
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
  // travel telemetry (Phase 13)
  speedKmh?: number; // effective speed this tick (road speed ÷ traffic)
  traffic?: string; // "clear" | "light" | "moderate" | "heavy"
  etaMin?: number | null; // in-world minutes to the next city, or null if resting
}

/** Provenance of generated content: the model, or a non-LLM fallback (Phase 13). */
export type GenSource = "llm" | "template" | "note" | "fallback";

/** Warm-tier organ result (Phase 3): the LLM-narrated line, attached late. */
export interface Voice {
  text: string;
  model: string;
  ms: number; // generation latency
  source?: GenSource; // "llm" when the model produced it (Phase 13)
}

/** Cold-tier organ results (Phase 9). Each is optional + budget/availability gated. */
export interface Hands {
  dataUri: string; // a self-contained SVG postcard
  caption: string;
}
export interface Eyes {
  observation: string; // VLM caption (moondream); present only when the organ is enabled
  model: string;
}
export interface Dreams {
  note: string; // milestone marker; real video reel is skipped on CPU
}

/** The five beat types a real-world signal can become (spec 03). */
export type Beat = "reaction" | "mood" | "detour" | "quest" | "stakes";

/** The one beat the Director chose for a tick — folds into DECIDE, written as an episode. */
export interface WorldEvent {
  signalKey: string;
  beat: Beat;
  text: string; // the narrative hook
  score: number; // storyScore that cleared the threshold
  effect: {
    mood?: string;
    moodTicks?: number;
    questText?: string;
    questDeadlineTick?: number;
    targetCity?: string;
    needsHelp?: boolean; // STAKES → consumed by the support loop (Phase 8)
  };
}

/** A multi-tick arc with a deadline (spec 03's QUEST). */
export interface Quest {
  text: string;
  targetCity: string;
  deadlineTick: number;
}

/** Recent beat, for novelty/cooldown pacing. */
export interface BeatRef {
  key: string;
  tick: number;
}

/** A "where should Elango go next?" poll the audience votes on (Phase 11). */
export interface Poll {
  forCity: string; // the decision is made when he arrives here
  candidates: { city: string; pitch: string; source?: GenSource }[]; // LLM-pitched nearby options
  openedTick: number;
}

/** One viewer vote for a destination (tallied per poll). */
export const pollVote = pgTable("poll_vote", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  forCity: text("for_city").notNull(),
  city: text("city").notNull(),
  sessionId: text("session_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export type WorldStateRow = typeof worldState.$inferSelect;
export type TickEventRow = typeof tickEvent.$inferSelect;
