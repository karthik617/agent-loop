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
  primaryKey,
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
  // Per-bot key (Phase 15). Each bot has exactly one world_state row.
  botId: text("bot_id").primaryKey().notNull().default("elango"),
  id: integer("id").notNull().default(1), // legacy singleton id — kept so pre-cast code/migrations stay valid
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
  wallet: real("wallet").notNull().default(0), // coins; widened to real (Phase 17) for per-km debits
  totalKm: real("total_km").notNull().default(0),
  tickCount: integer("tick_count").notNull().default(0),
  // ---- a human-like life: dwell + decide instead of always-travelling (Phase 17) ----
  lifeState: text("life_state").notNull().default("TRAVELING"), // SETTLING|EXPLORING|RESTING|WORKING|DECIDING|TRAVELING
  dwellUntilTick: integer("dwell_until_tick").notNull().default(0), // tickCount at which the current stay ends
  currentActivity: text("current_activity"), // free-text, e.g. "busking near the temple"
  pendingDecision: jsonb("pending_decision").$type<PendingDecision>(), // warm-tier LLM decision, applied by the hot path
  decisionRequestedTick: integer("decision_requested_tick").notNull().default(0), // guard against duplicate in-flight requests
  // ---- real earn/spend economy (Phase 17) ----
  dailyCost: real("daily_cost").notNull().default(8), // living cost per in-world day
  incomePerTick: real("income_per_tick").notNull().default(0), // earned per tick while WORKING
  workTicksLeft: integer("work_ticks_left").notNull().default(0), // countdown while WORKING
  currentMode: text("current_mode").notNull().default("walk"), // walk|bus|train|flight|boat
  lastTransport: text("last_transport"), // last mode actually used (telemetry/UI)
  lastDayBilled: integer("last_day_billed").notNull().default(0), // in-world day index already charged living cost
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
  // Phase 23 — a standing belief/resolution distilled by the nightly reflection pass
  // and injected into the next day's narration, so a character actually grows.
  belief: text("belief"),
  beliefDay: integer("belief_day").notNull().default(0), // in-world day the belief was last refreshed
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
  // Phase 21 — the character this viewer has "adopted" to follow, and a private
  // nickname only they see. Both nullable; a viewer can watch without adopting.
  followsBotId: text("follows_bot_id"),
  nickname: text("nickname"),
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
  whereabouts?: string; // human "where am I / how am I travelling" (Phase 17), e.g. "by train from Colombo to Madurai · almost there"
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
  // Phase 18: the worker stamps whether it actually enqueued an LLM line for this
  // event. true → the feed shows a "writing…" placeholder until the real line lands;
  // false → a silent in-between tick the feed hides (no canned line ever shown).
  // undefined on legacy rows → treated as "show as-is" for backward compatibility.
  narrate?: boolean;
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
  // economy + transport (Phase 17)
  mode?: TransportKey; // the transport actually used this tick
  legCost?: number; // coins debited this tick (travel + any living cost folded by the worker)
}

/** The five ways a character gets around (Phase 17). Detailed in lib/journey/transport.ts. */
export type TransportKey = "walk" | "bus" | "train" | "flight" | "boat";

/** A character's own life states (Phase 17) — replaces the always-travelling model. */
export type LifeState = "SETTLING" | "EXPLORING" | "RESTING" | "WORKING" | "DECIDING" | "TRAVELING";

/** A human-like life decision made by the navigator organ (qwen3:4b), applied by the
 *  deterministic hot path on the next tick. The LLM *chooses*; code *enforces* (money/transport). */
export interface PendingDecision {
  action: "stay" | "travel" | "rest" | "work";
  targetCity?: string; // when action === "travel"
  transport?: TransportKey; // chosen mode for the leg (validated/affordability-checked in code)
  stayTicks?: number; // for stay/rest/work: how long before re-deciding
  reason: string; // one-line human rationale (also a narration seed)
  decidedAtTick: number; // the bot's tickCount when produced — staleness guard
  model: string; // "qwen3:4b" | "fallback"
}

/** Provenance of generated content: the model, or a non-LLM fallback (Phase 13). */
export type GenSource = "llm" | "template" | "note" | "fallback";

/** Warm-tier organ result (Phase 3): the LLM-narrated line, attached late. */
export interface Voice {
  text: string;
  model: string;
  ms: number; // generation latency
  source?: GenSource; // "llm" when the model produced it (Phase 13)
  // a two-voice exchange when this is an encounter dialogue (Phase 15); `text`
  // holds the flattened version for clients that don't render the structured form.
  lines?: { speaker: string; text: string }[];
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

// ===========================================================================
// Phase 15 — a living cast: multiple bots, relationships, encounters, a
// strongly-scripted orchestrator, and a global serial LLM job queue.
// ===========================================================================

/** Generated personality knobs (0..1 unless noted) — deterministically tint a bot. */
export interface BotTraits {
  warmth: number;
  humor: number;
  courage: number;
  restlessness: number; // high → wanderer; low → stays near home
  dialect: string; // a flavour word, e.g. "Madurai Tamil"
  interjection: string; // their verbal tic, e.g. "machan", "aiyo", "da"
}

/** The cast registry — one row per character. Elango is the fixed anchor; the
 *  rest are procedurally generated (lib/world/generate.ts). */
export const bot = pgTable("bot", {
  slug: text("slug").primaryKey(),
  name: text("name").notNull(),
  archetype: text("archetype").notNull(), // musician | nurse | photographer | …
  systemPrompt: text("system_prompt").notNull(), // persona block for the Voice organ
  traits: jsonb("traits").$type<BotTraits>().notNull(),
  voiceModel: text("voice_model").notNull().default("llama3.2:3b"),
  color: text("color").notNull(), // contrast-safe map/feed accent
  icon: text("icon").notNull(), // Material Symbol glyph name
  homeCity: text("home_city").notNull(),
  startCity: text("start_city").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export type BotRow = typeof bot.$inferSelect;

/** The kinds of bond two bots can share. Symmetric kinds are stored in both
 *  directions; parent/child are directional. */
export type RelationKind =
  | "friend"
  | "family"
  | "sibling"
  | "parent"
  | "child"
  | "lover"
  | "partner"
  | "rival"
  | "colleague";

/** A directed edge a→b in the relationship graph. */
export const botRelationship = pgTable(
  "bot_relationship",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    a: text("a").notNull(), // bot slug
    b: text("b").notNull(), // bot slug
    kind: text("kind").$type<RelationKind>().notNull(),
    bond: real("bond").notNull().default(0.5), // 0..1 closeness, mutated by encounters
    note: text("note"), // "childhood friends from Madurai"
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("bot_relationship_a_idx").on(t.a)],
);

export type BotRelationshipRow = typeof botRelationship.$inferSelect;

/** Per-bot instructions an authored scenario hands down to the hot path. */
export interface ScenarioPayload {
  title: string; // the director's framing line, e.g. "Meena hurries to her brother"
  perBot: Record<
    string,
    {
      questText?: string;
      targetCity?: string;
      mood?: string;
      moodTicks?: number;
      beatText?: string; // a narrated hook for that bot's next tick
    }
  >;
}

/** An authored story arc the orchestrator drives across ticks (Phase 15). */
export const scenario = pgTable("scenario", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  key: text("key").notNull(), // stable id for pacing/dedupe, e.g. "reunion:elango+meena"
  kind: text("kind").notNull(), // reunion | rescue | group-trip | visit-family | lovers-meet | rivalry
  status: text("status").notNull().default("active"), // active | completed | expired
  participants: jsonb("participants").$type<string[]>().notNull(),
  targetCity: text("target_city"),
  payload: jsonb("payload").$type<ScenarioPayload>().notNull(),
  openedTick: integer("opened_tick").notNull(),
  deadlineTick: integer("deadline_tick"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export type ScenarioRow = typeof scenario.$inferSelect;

/** Singleton world-level clock + orchestrator pacing (Phase 15) + the director's
 *  own mood, which biases the scenarios it authors (Phase 16). */
export const worldClock = pgTable("world_clock", {
  id: integer("id").primaryKey().default(1), // always 1
  worldTick: integer("world_tick").notNull().default(0),
  lastScenarioTick: integer("last_scenario_tick").notNull().default(0),
  scenarioHistory: jsonb("scenario_history").$type<BeatRef[]>().notNull().default([]),
  mood: text("mood").notNull().default("playful"), // the orchestrator's temperament
  moodUntil: integer("mood_until").notNull().default(0), // worldTick the mood drifts
  lastSpawnTick: integer("last_spawn_tick").notNull().default(0), // pacing for reliable newcomers (Phase 17)
});

export type WorldClockRow = typeof worldClock.$inferSelect;

/** Dedupe guard so one meeting isn't re-fired every tick (Phase 15). */
export const encounterState = pgTable("encounter_state", {
  pair: text("pair").primaryKey(), // canonical "a|b" (slugs sorted)
  city: text("city").notNull(),
  lastTick: integer("last_tick").notNull(),
  count: integer("count").notNull().default(0),
});

export type EncounterStateRow = typeof encounterState.$inferSelect;

// ===========================================================================
// Phase 17 — a human-like life: per-bot place memory so a character only
// revisits somewhere they genuinely loved, and otherwise seeks novelty.
// ===========================================================================

/** How a bot feels about a city it has stayed in. One row per (bot, city). */
export const placeAffinity = pgTable(
  "place_affinity",
  {
    botId: text("bot_id").notNull(),
    city: text("city").notNull(),
    affinity: real("affinity").notNull().default(0.5), // 0..1 — how much they liked it
    visitCount: integer("visit_count").notNull().default(0),
    lastVisitTick: integer("last_visit_tick").notNull().default(0), // worldTick of the last stay
    memory: text("memory"), // one-line "what happened here"
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.botId, t.city] }), index("place_affinity_bot_idx").on(t.botId)],
);

export type PlaceAffinityRow = typeof placeAffinity.$inferSelect;
