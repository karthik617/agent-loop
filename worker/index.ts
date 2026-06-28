/**
 * Elango's brain — the always-on tick loop.
 *
 * A standalone Node process (run via tsx) so the character keeps living
 * independently of the Next.js request lifecycle. Each tick runs the pure hot
 * path and persists one event + the advanced world state.
 *
 * Elango lives on real Indian Standard Time — he walks by day and rests at night,
 * IST. Pace is a separate knob (WORLD_MIN_PER_TICK = sim-minutes travelled per tick).
 *
 * Env:
 *   TICK_MS            tick interval (default 8000; spec target is 30–60s)
 *   MAX_TICKS          stop after N ticks (tests/demos; default: run forever)
 *   WORLD_MIN_PER_TICK travel distance per tick, as sim-minutes of road (default 20)
 *   MOCK_HOUR          force the IST hour (tests/demos)
 */
import { performance } from "node:perf_hooks";
import { loadEnv } from "../lib/env";
import { sql } from "../lib/db";
import {
  getOrInitBotState,
  commitTick,
  attachVoice,
  attachEyes,
  topVote,
  setPoll,
  enrichPoll,
  recordEncounter,
  seedMood,
  recordMessage,
  setPendingDecision,
  markDecisionRequested,
  clearPendingDecision,
  setBelief,
} from "../lib/brain/store";
import { getAffinities, upsertAffinity, computeStayScore } from "../lib/memory/places";
import { navigate, type NavigatorInput } from "../lib/organs/navigator";
import { ollamaOutstanding } from "../lib/ollama-gate";
import { ELANGO } from "../lib/world/generate";
import { haversineKm } from "../lib/journey/geo";
import { generateCorrespondence, MEDIUMS } from "../lib/organs/correspond";
import {
  activeBots,
  listRelationships,
  adjustBond,
  getEncounterStates,
  recordEncounterFired,
  bumpWorldTick,
} from "../lib/world/store";
import { detectEncounters, type EncounterInput } from "../lib/world/encounters";
import { advanceWorld, type OrchestratorBot } from "../lib/world/orchestrator";
import { generateDialogue } from "../lib/organs/dialogue";
import type { BotRelationshipRow, RelationKind } from "../lib/db/schema";
import { runTick, DEFAULT_TICK_CONFIG, type Senses, type TickConfig } from "../lib/brain/tick";
import { modeByKey } from "../lib/journey/transport";
import { WORK_THRESHOLD } from "../lib/economy/profiles";
import { nearestCandidates } from "../lib/journey/destinations";
import { pitchCandidates } from "../lib/organs/suggest";
import { getWeather } from "../lib/perceive/weather";
import { moonPhase } from "../lib/perceive/sky";
import { narrate, type Persona } from "../lib/organs/voice";
import type { BotRow } from "../lib/db/schema";
import { rememberFact } from "../lib/memory/facts";
import { cityByName } from "../lib/journey/route";
import { getLeg } from "../lib/journey/routing";
import { consolidate } from "../lib/brain/sleep";
import { reflectBelief } from "../lib/brain/reflect";
import { gatherSignals, chooseBeat } from "../lib/events/engine";
import { makeBudget } from "../lib/brain/budget";
import { renderPostcard } from "../lib/organs/postcard";
import { eyesAvailable, observe } from "../lib/organs/eyes";
import { getPlacePhoto, fetchImageBase64 } from "../lib/perceive/photo";
import { istWallClock } from "../lib/time";

loadEnv();

// Phase 17 — lifelike-slow pacing. A visit is a real, multi-day stay; trips take
// in-world days. SPEED is the single dial (higher = faster world); it scales the
// in-world minutes advanced per tick, and dwell windows (kept in days) scale with it.
const SPEED = Number(process.env.SPEED ?? 1);
const TICK_MS = Number(process.env.TICK_MS ?? 45000); // real ms between ticks (30–60s band)
const MAX_TICKS = process.env.MAX_TICKS ? Number(process.env.MAX_TICKS) : Infinity;
const WORLD_MIN_PER_TICK = Number(process.env.WORLD_MIN_PER_TICK ?? Math.round(60 * SPEED)); // ~1 tick ≈ 1 in-world hour
const TICKS_PER_DAY = Math.max(1, Math.round(1440 / WORLD_MIN_PER_TICK));
const DECISION_STALE_TICKS = Number(process.env.DECISION_STALE_TICKS ?? 6); // re-request a lost decision after this many ticks
const numEnv = (k: string, d: number) => (process.env[k] ? Number(process.env[k]) : d);
// the hot-path config, with optional env overrides for dwell length (the E2E shrinks
// stays to keep its bursts fast + deterministic; production uses the lifelike defaults)
const TICK_CFG: TickConfig = {
  ...DEFAULT_TICK_CONFIG,
  minutesPerTick: WORLD_MIN_PER_TICK,
  settleDays: numEnv("SETTLE_DAYS", DEFAULT_TICK_CONFIG.settleDays),
  exploreDays: numEnv("EXPLORE_DAYS", DEFAULT_TICK_CONFIG.exploreDays),
  restDays: numEnv("REST_DAYS", DEFAULT_TICK_CONFIG.restDays),
  workDays: numEnv("WORK_DAYS", DEFAULT_TICK_CONFIG.workDays),
};
const MOCK_HOUR = process.env.MOCK_HOUR ? Number(process.env.MOCK_HOUR) : null; // force IST hour (tests)
const VOICE_LIMIT = process.env.VOICE_LIMIT ? Number(process.env.VOICE_LIMIT) : Infinity;
const SLEEP_IN_WORKER = process.env.SLEEP_IN_WORKER === "1"; // run consolidate at midnight IST
const REFLECTION_OFFLINE = process.env.REFLECTION_OFFLINE === "1"; // skip nightly per-bot reflection (Phase 23)
// encounters (Phase 15)
const ENCOUNTER_RADIUS_KM = Number(process.env.ENCOUNTER_RADIUS_KM ?? 8);
const ENCOUNTER_COOLDOWN_TICKS = Number(process.env.ENCOUNTER_COOLDOWN_TICKS ?? 20);
const DIALOGUE_OFFLINE = process.env.DIALOGUE_OFFLINE === "1"; // record meeting + effects, skip the LLM
// orchestrator (Phase 15)
const ORCHESTRATOR_OFFLINE = process.env.ORCHESTRATOR_OFFLINE === "1"; // never author scenarios
// remote correspondence (Phase 16)
const CORRESPOND_EVERY = Number(process.env.CORRESPOND_EVERY ?? 7); // a message roughly every N world-ticks
const CORRESPOND_KM = Number(process.env.CORRESPOND_KM ?? 1500); // only truly distant pairs write
const CORRESPOND_OFFLINE = process.env.CORRESPOND_OFFLINE === "1"; // record the note, skip the LLM body
const MOCK_SCENARIO = process.env.MOCK_SCENARIO ?? null; // force a scenario kind (tests)
const MOCK_SPAWN = process.env.MOCK_SPAWN; // "1" force a newcomer, "0" suppress (tests)

let running = true;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// async warm-tier work in flight — drained before shutdown so it isn't cut off
const inflight = new Set<Promise<unknown>>();
let voiceCount = 0;
// last good weather per bot location — carried forward on a fetch miss (per-bot in the cast)
const lastWeatherByBot = new Map<string, Awaited<ReturnType<typeof getWeather>>>();
// the last few spoken lines per bot (anti-repetition) + the last tick each bot narrated
// (so a long, calm stay produces a believable diary instead of an hourly monologue).
const recentLinesByBot = new Map<string, string[]>();
const lastNarrateTickByBot = new Map<string, number>();
// Calm-stay diary cadence: roughly once per in-world day, so a multi-day stay reads
// like a few diary entries rather than an hourly monologue. Meaningful beats (arrival,
// a decision applied, a mood shift, peril, a world beat) always narrate regardless.
const NARRATE_GAP = Number(process.env.NARRATE_GAP ?? TICKS_PER_DAY);
// Every model call is serialized by the Ollama gate (lib/ollama-gate), so CPU is no
// longer thrashed by concurrent narration — we no longer DROP a beat's voice under a
// concurrency cap. Instead we keep at most ONE narration in flight PER BOT, so a slow
// CPU just narrates a little behind without ever stacking stale lines for one character.
const narrating = new Set<string>();

// budget guard. Phase 16: every tick speaks via the LLM (no canned-line fallback as
// the final word), so minEmotion defaults to 0 — only an explicit BUDGET_HOURLY /
// VOICE_LIMIT throttles it (used by the deterministic E2E).
const budget = makeBudget({
  hourlyCap: process.env.BUDGET_HOURLY ? Number(process.env.BUDGET_HOURLY) : Infinity,
  minEmotion: process.env.BUDGET_MIN_EMOTION ? Number(process.env.BUDGET_MIN_EMOTION) : 0,
});

/** Real IST wall clock (optionally hour-forced for tests via MOCK_HOUR). */
function nowIST(): Date {
  const d = istWallClock();
  if (MOCK_HOUR !== null) d.setHours(MOCK_HOUR);
  return d;
}

/** A bot's tick outcome, kept for the world-level phase (encounters/orchestrator). */
export interface BotSnapshot {
  botId: string;
  bot: BotRow | null;
  state: Awaited<ReturnType<typeof getOrInitBotState>>;
  result: ReturnType<typeof runTick>;
}

/**
 * One bot's tick: the pure hot path + its async organs (postcard, poll, photo,
 * eyes, memory, voice). `bot` is null for the legacy single-bot fallback (Elango
 * defaults). Returns a snapshot the world phase can read.
 */
async function tickBot(bot: BotRow | null, inWorldDate: Date, worldTick: number): Promise<BotSnapshot> {
  const botId = bot?.slug ?? "elango";
  const name = bot?.name ?? "Elango";
  const persona: Persona | null = bot
    ? { name: bot.name, systemPrompt: bot.systemPrompt, voiceModel: bot.voiceModel, traits: bot.traits }
    : null;
  const tickPersona = bot ? { interjection: bot.traits?.interjection } : null;

  const state = await getOrInitBotState(botId);
  const tick = state.tickCount + 1;

  // ---- perceive: real senses (cached weather + computed moon), off the hot timer ----
  const freshWeather = await getWeather(state.lat, state.lon);
  if (freshWeather) lastWeatherByBot.set(botId, freshWeather);
  const senses: Senses = {
    weather: freshWeather ?? lastWeatherByBot.get(botId) ?? null, // never blank the sky on a miss
    moon: moonPhase(new Date()),
  };

  // ---- dynamic path: the current leg's road geometry (cached OSM / straight) ----
  const leg = await getLeg(state.fromCity, state.toCity);

  // ---- emergent events: ingest signals → score → Director picks ≤1 beat ----
  const signals = gatherSignals({
    state,
    tick,
    weather: senses.weather,
    inWorldDate,
    nextCity: cityByName(state.toCity) ?? { name: state.toCity, note: "" },
    ticksPerDay: TICKS_PER_DAY,
    mock: process.env.MOCK_SIGNAL,
  });
  const beatChoice = chooseBeat(signals, state, tick);

  // ---- audience steering: the leading vote for the city he's arriving at ----
  const votedTarget = await topVote(state.toCity);

  // ---- hot path: pure compute, timed against the liveness budget ----
  const t0 = performance.now();
  const result = runTick(
    state,
    inWorldDate,
    senses,
    beatChoice.event,
    leg,
    votedTarget,
    TICK_CFG,
    tickPersona,
  );
  const hotMs = Math.round(performance.now() - t0);

  // ---- cold tier: a postcard at milestones; dreams stubbed on CPU ----
  const beat = beatChoice.event;
  const arrivedNow = result.next.fromCity !== state.fromCity;
  const milestone = arrivedNow || (beat ? beat.score >= 0.6 : false);
  const hands = milestone
    ? renderPostcard({
        city: result.perceive.city,
        partOfDay: result.perceive.partOfDay,
        weather: result.perceive.weather,
        tempC: result.perceive.tempC,
        totalKm: result.next.totalKm,
        mood: result.decide.mood,
      })
    : null;
  const dreams = beat?.beat === "stakes" ? { note: "a dream reel would render here on a GPU" } : null;

  // ---- decide (BEFORE commit) whether THIS event earns an LLM line, so the stored
  //      event carries the marker the feed uses: true → show a "writing…" placeholder
  //      until the real line lands; false → a silent in-between tick the feed hides, so
  //      a viewer never reads a canned template line. Meaningful beats (arrival, a
  //      decision applied, a mood shift, peril, a world beat) always narrate; a calm,
  //      lingering stay narrates at a daily diary cadence. One narration per bot at a
  //      time (the Ollama gate serializes CPU) — we never drop a beat's voice. ----
  const recentLines = recentLinesByBot.get(botId) ?? [];
  const lastNarrate = lastNarrateTickByBot.get(botId) ?? -NARRATE_GAP;
  const meaningful = result.decide.spend > 0;
  const calmDiaryDue = result.next.tickCount - lastNarrate >= NARRATE_GAP;
  const wantVoice = meaningful || calmDiaryDue;
  const willNarrate =
    wantVoice && !narrating.has(botId) && voiceCount < VOICE_LIMIT && budget.allow(result.decide.spend);
  result.decide.narrate = willNarrate;

  const event = await commitTick(botId, result, hotMs, {
    world: beat,
    lastBeatTick: beatChoice.lastBeatTick,
    beatHistory: beatChoice.beatHistory,
    hands,
    dreams,
  });

  // ---- dynamic path: on arrival, warm the next leg's geometry for the next tick ----
  if (result.next.toCity !== state.toCity || result.next.fromCity !== state.fromCity) {
    const pf = getLeg(result.next.fromCity, result.next.toCity)
      .then(() => {})
      .catch(() => {})
      .finally(() => inflight.delete(pf));
    inflight.add(pf);
  }

  // ---- Phase 17: a consumed decision is cleared; a finished stay shapes place memory ----
  if (result.appliedDecision) {
    await clearPendingDecision(botId); // the hot path applied it — clear before the next tick reads it
    // on actually leaving a city, fold the completed stay into how the bot feels about it
    if (result.next.lifeState === "TRAVELING" && state.city && state.city !== "the road") {
      const stayScore = computeStayScore({
        mood: result.next.mood,
        wallet: result.next.wallet,
        eventScore: beat?.score ?? null,
      });
      const af = upsertAffinity({ botId, city: state.city, stayScore, worldTick, memory: `left feeling ${result.next.mood}` })
        .catch(() => {})
        .finally(() => inflight.delete(af));
      inflight.add(af);
    }
  }

  // ---- votes: open a "where next?" poll for the city he's now heading to ----
  if (state.poll?.forCity !== result.next.toCity) {
    const forCity = result.next.toCity;
    const cands = nearestCandidates(forCity, {
      visited: result.next.visited,
      questTarget: result.next.quest?.targetCity ?? null,
      k: 3,
    });
    await setPoll(botId, {
      forCity,
      candidates: cands.map((c) => ({ city: c, pitch: cityByName(c)?.note ?? "", source: "note" })),
      openedTick: result.next.tickCount,
    });
    const pj = pitchCandidates(cands)
      .then((p) => enrichPoll(botId, forCity, p))
      .catch(() => {})
      .finally(() => inflight.delete(pj));
    inflight.add(pj);
  }

  // ---- real eyes: ensure a real photo of where he is (cached, async) ----
  const pf2 = getPlacePhoto(result.perceive.city)
    .catch(() => null)
    .finally(() => inflight.delete(pf2));
  inflight.add(pf2);

  // ---- cold tier: Eyes (VLM) — looks at the REAL photo; off by default on CPU ----
  if (milestone && (await eyesAvailable())) {
    const job = getPlacePhoto(result.perceive.city)
      .then(async (photo) => {
        if (!photo) return;
        const b64 = await fetchImageBase64(photo.url);
        if (!b64) return;
        const eyes = await observe(b64);
        if (eyes) await attachEyes(event.seq, eyes);
      })
      .catch(() => {})
      .finally(() => inflight.delete(job));
    inflight.add(job);
  }

  const beatTag = beat ? ` BEAT:${beat.beat}(${beat.score})` : "";
  const gen = willNarrate ? ` gen=voice→llm[q${ollamaOutstanding()}]` : " gen=silent";
  console.log(
    `[worker] ${botId} #${event.seq} (#${result.next.tickCount}) ${result.perceive.clock} ${result.decide.intent} ` +
      `${state.fromCity}→${state.toCity}[${leg.source}] @ ${result.perceive.city} ` +
      `e=${result.act.energy} mood=${result.decide.mood}${beatTag}${gen} hot=${hotMs}ms :: ${result.act.storyTemplate}`,
  );

  // ---- memory: distil a place fact on arrival (async, embedded for recall) ----
  if (result.decide.intent === "arriving") {
    const wp = cityByName(result.perceive.city);
    const factText = wp
      ? `${name} visited ${wp.name} — ${wp.note}`
      : `${name} passed through ${result.perceive.city}`;
    const fact = rememberFact({ subject: "place", text: factText, salience: 0.6, sourceSeq: event.seq })
      .catch(() => false)
      .finally(() => inflight.delete(fact));
    inflight.add(fact);
  }

  // ---- warm tier: the LLM line for this event (decided + stamped above). Fired
  //      async, never on the hot path; recent lines are fed in to avoid repetition. ----
  if (willNarrate) {
    budget.record();
    voiceCount += 1;
    narrating.add(botId);
    lastNarrateTickByBot.set(botId, result.next.tickCount);
    const job = narrate(result, persona, recentLines, state.belief)
      .then(async (voice) => {
        if (voice) {
          await attachVoice(event.seq, voice);
          recentLinesByBot.set(botId, [...recentLines, voice.text].slice(-3));
          console.log(`[worker]   ↳ voice ${botId} ${event.seq} (${voice.ms}ms): ${voice.text}`);
        }
      })
      .catch(() => {})
      .finally(() => {
        narrating.delete(botId);
        inflight.delete(job);
      });
    inflight.add(job);
  }

  return { botId, bot, state, result };
}

/** Bond nudge, mood seed and narrative verb for a meeting, by relationship kind. */
function encounterEffect(kind: RelationKind): { bondDelta: number; mood: string; verb: string } {
  switch (kind) {
    case "rival": return { bondDelta: -0.03, mood: "prickly", verb: "squares off with" };
    case "lover":
    case "partner": return { bondDelta: 0.05, mood: "delighted", verb: "reunites with" };
    case "sibling":
    case "family": return { bondDelta: 0.04, mood: "delighted", verb: "runs into" };
    default: return { bondDelta: 0.03, mood: "content", verb: "runs into" };
  }
}

function findRel(rels: BotRelationshipRow[], a: string, b: string): BotRelationshipRow | undefined {
  return rels.find((r) => r.a === a && r.b === b) ?? rels.find((r) => r.a === b && r.b === a);
}

/** Build the live conversational situation for a bot from its tick snapshot. */
function participantOf(s: BotSnapshot): import("../lib/organs/dialogue").DialogueParticipant {
  const next = s.result.next;
  // the most recent DISTINCT city they came from (visited ends with the current city)
  const visited = next.visited ?? [];
  const prior = [...visited].reverse().find((c) => c && c !== next.city) ?? null;
  return {
    name: s.bot!.name,
    systemPrompt: s.bot!.systemPrompt,
    traits: s.bot!.traits,
    whereabouts: next.currentActivity ?? null,
    fromCity: prior,
    transport: next.lastTransport ? modeByKey(next.lastTransport).label : null,
    broke: next.wallet < WORK_THRESHOLD,
    mood: s.result.decide.mood,
    recentLine: recentLinesByBot.get(s.botId)?.at(-1) ?? null,
  };
}

/**
 * Phase B: detect co-located bots, fire a meeting (deduped), apply bond + mood
 * effects, and (always, unless offline) generate their dialogue async.
 */
async function runEncounters(snapshots: BotSnapshot[], worldTick: number): Promise<void> {
  const cast = snapshots.filter((s) => s.bot); // only registered cast members meet
  if (cast.length < 2) return;
  const inputs: EncounterInput[] = cast.map((s) => ({
    botId: s.botId,
    name: s.bot!.name,
    lat: s.result.next.lat,
    lon: s.result.next.lon,
    city: s.result.next.city,
    mood: s.result.decide.mood,
  }));
  const candidates = detectEncounters(inputs, ENCOUNTER_RADIUS_KM);
  if (!candidates.length) return;

  const [states, rels] = await Promise.all([getEncounterStates(), listRelationships()]);
  const byId = new Map(snapshots.map((s) => [s.botId, s]));

  for (const c of candidates) {
    const prev = states.get(c.pair);
    const fire = !prev || c.city !== prev.city || worldTick - prev.lastTick > ENCOUNTER_COOLDOWN_TICKS;
    if (!fire) continue;
    await recordEncounterFired(c.pair, c.city, worldTick);

    const rel = findRel(rels, c.a.botId, c.b.botId);
    const kind: RelationKind = rel?.kind ?? "friend";
    const eff = encounterEffect(kind);
    // Phase 23 — make the consequence of the meeting visible in the feed.
    const consequence =
      eff.bondDelta > 0 ? " They part a little closer than before." : eff.bondDelta < 0 ? " The old chill lingers after." : "";
    const line = `${c.a.name} ${eff.verb} ${c.b.name} in ${c.city}.${consequence}`;

    const event = await recordEncounter({
      botId: c.a.botId,
      participants: [c.a.botId, c.b.botId],
      city: c.city,
      lat: c.a.lat,
      lon: c.a.lon,
      mood: eff.mood,
      line,
    });

    const sa = byId.get(c.a.botId);
    const sb = byId.get(c.b.botId);
    await Promise.all([
      adjustBond(c.a.botId, c.b.botId, eff.bondDelta),
      adjustBond(c.b.botId, c.a.botId, eff.bondDelta),
      sa ? seedMood(c.a.botId, eff.mood, sa.result.next.tickCount + 3) : Promise.resolve(),
      sb ? seedMood(c.b.botId, eff.mood, sb.result.next.tickCount + 3) : Promise.resolve(),
    ]);
    console.log(`[worker]   ↳ encounter ${c.pair} @ ${c.city} (${kind})`);

    // always-LLM dialogue (unless offline), attached late like narration —
    // grounded in each character's real situation (travel, work, money, mood)
    if (!DIALOGUE_OFFLINE && sa?.bot && sb?.bot) {
      const job = generateDialogue({
        a: participantOf(sa),
        b: participantOf(sb),
        kind,
        note: rel?.note,
        city: c.city,
        model: sa.bot.voiceModel,
        seed: worldTick + c.city.length,
      })
        .then(async (v) => {
          if (v) {
            await attachVoice(event.seq, v);
            console.log(`[worker]   ↳ dialogue ${event.seq}: ${v.text.slice(0, 70)}…`);
          }
        })
        .catch(() => {})
        .finally(() => inflight.delete(job));
      inflight.add(job);
    }
  }
}

/**
 * Phase B (Phase 17): every bot that has finished its stay decides its own next move
 * via the navigator (the qwen3 reasoning brain), warm-tier + async. The decision lands
 * as world_state.pendingDecision; the deterministic hot path applies it on a later tick.
 * Slow on CPU by design — while it thinks, the bot simply lingers a little longer.
 */
async function runDecisions(snapshots: BotSnapshot[], worldTick: number): Promise<void> {
  void worldTick;
  const deciders = snapshots.filter((s) => s.result.next.lifeState === "DECIDING");
  if (!deciders.length) return;
  const rels = await listRelationships();
  const cityById = new Map(snapshots.map((s) => [s.botId, s.result.next.city]));
  const nameById = new Map(snapshots.map((s) => [s.botId, s.bot?.name ?? ELANGO.name]));

  for (const s of deciders) {
    const next = s.result.next;
    const tick = next.tickCount;
    const requested = s.state.decisionRequestedTick ?? 0;
    const justEntered = s.state.lifeState !== "DECIDING";
    // fire once per deciding episode; re-request only if a prior one seems lost
    if (!justEntered && tick - requested <= DECISION_STALE_TICKS) continue;

    const aff = await getAffinities(s.botId);
    const affinityByCity: NavigatorInput["affinityByCity"] = {};
    for (const [city, row] of Object.entries(aff)) {
      affinityByCity[city] = { affinity: row.affinity, visitCount: row.visitCount, memory: row.memory };
    }
    const candidateCities = nearestCandidates(next.city, {
      visited: next.visited,
      questTarget: next.quest?.targetCity ?? null,
      k: 4,
      affinityByCity,
    });
    const votedTarget = await topVote(next.city);
    const pulls = rels
      .filter((r) => r.a === s.botId)
      .map((r) => ({ name: nameById.get(r.b) ?? r.b, city: cityById.get(r.b) ?? "", kind: r.kind, bond: r.bond }))
      .filter((p) => p.city && p.city !== "the road")
      .slice(0, 5);

    const persona = s.bot
      ? { name: s.bot.name, systemPrompt: s.bot.systemPrompt, interjection: s.bot.traits?.interjection }
      : { name: ELANGO.name, systemPrompt: ELANGO.systemPrompt, interjection: ELANGO.traits.interjection };

    const input: NavigatorInput = {
      persona,
      fromCity: next.city,
      city: next.city,
      wallet: next.wallet,
      energy: next.energy,
      mood: next.mood,
      dailyCost: s.state.dailyCost,
      visited: next.visited,
      candidateCities,
      affinityByCity,
      pulls,
      votedTarget,
      questTarget: next.quest?.targetCity ?? null,
      nowTick: tick,
    };

    await markDecisionRequested(s.botId, tick);
    const job = navigate(input)
      .then(async (d) => {
        await setPendingDecision(s.botId, d);
        console.log(
          `[worker]   ↳ decision ${s.botId}: ${d.action}${d.targetCity ? ` → ${d.targetCity}` : ""}` +
            `${d.transport ? ` (${d.transport})` : ""} [${d.model}] — ${d.reason}`,
        );
      })
      .catch(() => {})
      .finally(() => inflight.delete(job));
    inflight.add(job);
  }
}

/**
 * Phase B (Phase 16): keep far-flung related bots in touch. Periodically one
 * sends the other a message via some medium; bonds tick up; the LLM body attaches
 * async. mood=melancholy makes the director especially fond of letters.
 */
async function runCorrespondence(snapshots: BotSnapshot[], worldTick: number, mood: string): Promise<void> {
  const cast = snapshots.filter((s) => s.bot);
  if (cast.length < 2) return;
  const due = mood === "melancholy" || worldTick % CORRESPOND_EVERY === 0;
  if (!due) return;

  const rels = await listRelationships();
  const byId = new Map(cast.map((s) => [s.botId, s]));
  const pairs: { a: BotSnapshot; b: BotSnapshot; rel: BotRelationshipRow; km: number }[] = [];
  for (const r of rels) {
    if (r.a >= r.b) continue; // one direction per undirected pair
    const a = byId.get(r.a);
    const b = byId.get(r.b);
    if (!a || !b) continue;
    const km = haversineKm(
      { lat: a.result.next.lat, lon: a.result.next.lon },
      { lat: b.result.next.lat, lon: b.result.next.lon },
    );
    if (km < CORRESPOND_KM) continue;
    pairs.push({ a, b, rel: r, km });
  }
  if (!pairs.length) return;
  pairs.sort((x, y) => y.km - x.km);
  const chosen = pairs[Math.floor(worldTick / Math.max(1, CORRESPOND_EVERY)) % pairs.length];
  const sender = chosen.a;
  const recip = chosen.b;
  if (!sender.bot || !recip.bot) return;
  const medium = MEDIUMS[worldTick % MEDIUMS.length];
  const line = `${sender.bot.name} sends ${recip.bot.name} ${medium} from ${sender.result.next.city}.`;

  const event = await recordMessage({
    fromId: sender.botId,
    toId: recip.botId,
    city: sender.result.next.city,
    medium,
    line,
  });
  await Promise.all([adjustBond(sender.botId, recip.botId, 0.02), adjustBond(recip.botId, sender.botId, 0.02)]);
  console.log(`[worker]   ↳ message ${sender.botId}→${recip.botId} (${medium})`);

  if (!CORRESPOND_OFFLINE) {
    const job = generateCorrespondence({
      from: { name: sender.bot.name, systemPrompt: sender.bot.systemPrompt, traits: sender.bot.traits },
      toName: recip.bot.name,
      kind: chosen.rel.kind,
      fromCity: sender.result.next.city,
      medium,
      model: sender.bot.voiceModel,
    })
      .then((v) => v && attachVoice(event.seq, v))
      .catch(() => {})
      .finally(() => inflight.delete(job));
    inflight.add(job);
  }
}

async function main() {
  console.log(`[worker] starting — tick=${TICK_MS}ms maxTicks=${MAX_TICKS}`);
  let n = 0;
  let prevDay = -1;

  while (running && n < MAX_TICKS) {
    const inWorldDate = nowIST();
    const worldTick = await bumpWorldTick();

    // ---- nightly passes at real IST midnight (world-level), off the hot path ----
    const day = Math.floor(inWorldDate.getTime() / 86400000);
    if (prevDay >= 0 && day > prevDay) {
      if (SLEEP_IN_WORKER) {
        const job = consolidate()
          .then((r) => console.log(`[worker]   ↳ sleep pass: ${JSON.stringify(r)}`))
          .catch(() => {})
          .finally(() => inflight.delete(job));
        inflight.add(job);
      }
      // Phase 23 — each character reflects on the day into a standing belief that
      // colours tomorrow's narration. One gated LLM call per bot per in-world day.
      if (!REFLECTION_OFFLINE) {
        for (const b of await activeBots()) {
          const persona: Persona = { name: b.name, systemPrompt: b.systemPrompt, voiceModel: b.voiceModel, traits: b.traits };
          const job = reflectBelief(b.slug, persona)
            .then(async (belief) => {
              if (belief) {
                await setBelief(b.slug, belief, day);
                console.log(`[worker]   ↳ reflection ${b.slug}: ${belief}`);
              }
            })
            .catch(() => {})
            .finally(() => inflight.delete(job));
          inflight.add(job);
        }
      }
    }
    prevDay = day;

    // ---- Phase A: tick every active bot (sequential, deterministic, hot path) ----
    // No cast seeded → legacy single-bot Elango (keeps phases 0–13 unchanged).
    const roster = await activeBots();
    const cast: (BotRow | null)[] = roster.length ? roster : [null];
    const snapshots: BotSnapshot[] = [];
    for (const b of cast) {
      if (!running) break;
      try {
        snapshots.push(await tickBot(b, inWorldDate, worldTick));
      } catch (err) {
        // one bot's bad tick must not take down the whole world
        console.error(`[worker] tick failed for ${b?.slug ?? "elango"}:`, (err as Error).message);
      }
    }

    // ---- Phase B: world-level — encounters, each bot's own life decision, the light director ----
    if (running) await runEncounters(snapshots, worldTick);
    if (running) await runDecisions(snapshots, worldTick); // every bot decides its own next move (Phase 17)
    const orchBots: OrchestratorBot[] = snapshots
      .filter((s) => s.bot)
      .map((s) => ({
        botId: s.botId,
        name: s.bot!.name,
        city: s.result.next.city,
        lat: s.result.next.lat,
        lon: s.result.next.lon,
        energy: s.result.next.energy,
        needsHelp: s.result.next.needsHelp,
        hasQuest: !!s.result.next.quest,
        tickCount: s.result.next.tickCount,
      }));
    if (running && orchBots.length >= 1) {
      const rels = await listRelationships();
      const r = await advanceWorld(orchBots, rels, {
        worldTick,
        mock: MOCK_SCENARIO,
        offline: ORCHESTRATOR_OFFLINE,
        spawn: MOCK_SPAWN === undefined ? undefined : MOCK_SPAWN === "1",
        ticksPerDay: TICKS_PER_DAY,
      });
      if (r.authored) console.log(`[worker]   ↳ ambient event: ${r.authored} (director: ${r.mood})`);
      if (r.spawned) console.log(`[worker]   ↳ newcomer arrived: ${r.spawned}`);
      if (running) await runCorrespondence(snapshots, worldTick, r.mood);
    }

    n += 1;
    if (running && n < MAX_TICKS) await sleep(TICK_MS);
  }

  if (inflight.size) {
    console.log(`[worker] draining ${inflight.size} async organ job(s)…`);
    await Promise.allSettled([...inflight]);
  }
  console.log(`[worker] stopped after ${n} world-ticks`);
  await sql.end();
  process.exit(0);
}

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    console.log(`[worker] ${sig} — finishing current tick`);
    running = false;
  });
}

main().catch(async (err) => {
  console.error("[worker] fatal", err);
  await sql.end({ timeout: 5 }).catch(() => {});
  process.exit(1);
});
