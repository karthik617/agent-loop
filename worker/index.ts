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
import { getOrInitWorldState, commitTick, attachVoice, attachEyes, topVote, setPoll, enrichPoll } from "../lib/brain/store";
import { runTick, DEFAULT_TICK_CONFIG, type Senses } from "../lib/brain/tick";
import { nearestCandidates } from "../lib/journey/destinations";
import { pitchCandidates } from "../lib/organs/suggest";
import { getWeather } from "../lib/perceive/weather";
import { moonPhase } from "../lib/perceive/sky";
import { narrate } from "../lib/organs/voice";
import { rememberFact } from "../lib/memory/facts";
import { cityByName } from "../lib/journey/route";
import { getLeg } from "../lib/journey/routing";
import { consolidate } from "../lib/brain/sleep";
import { gatherSignals, chooseBeat } from "../lib/events/engine";
import { makeBudget } from "../lib/brain/budget";
import { renderPostcard } from "../lib/organs/postcard";
import { eyesAvailable, observe } from "../lib/organs/eyes";
import { getPlacePhoto, fetchImageBase64 } from "../lib/perceive/photo";
import { istWallClock } from "../lib/time";

loadEnv();

const TICK_MS = Number(process.env.TICK_MS ?? 8000);
const MAX_TICKS = process.env.MAX_TICKS ? Number(process.env.MAX_TICKS) : Infinity;
const WORLD_MIN_PER_TICK = Number(process.env.WORLD_MIN_PER_TICK ?? 20); // pace knob (sim-minutes of travel per tick)
const MOCK_HOUR = process.env.MOCK_HOUR ? Number(process.env.MOCK_HOUR) : null; // force IST hour (tests)
const VOICE_LIMIT = process.env.VOICE_LIMIT ? Number(process.env.VOICE_LIMIT) : Infinity;
const SLEEP_IN_WORKER = process.env.SLEEP_IN_WORKER === "1"; // run consolidate at midnight IST

let running = true;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// async warm-tier work in flight — drained before shutdown so it isn't cut off
const inflight = new Set<Promise<unknown>>();
let voiceCount = 0;
let lastWeather: Awaited<ReturnType<typeof getWeather>> = null; // carried forward on a fetch miss

// budget guard: only the big moments earn the (relatively) expensive Voice organ
const budget = makeBudget({
  hourlyCap: process.env.BUDGET_HOURLY ? Number(process.env.BUDGET_HOURLY) : Infinity,
  minEmotion: process.env.BUDGET_MIN_EMOTION ? Number(process.env.BUDGET_MIN_EMOTION) : 0.25,
});

/** Real IST wall clock (optionally hour-forced for tests via MOCK_HOUR). */
function nowIST(): Date {
  const d = istWallClock();
  if (MOCK_HOUR !== null) d.setHours(MOCK_HOUR);
  return d;
}

async function main() {
  console.log(`[worker] starting — tick=${TICK_MS}ms maxTicks=${MAX_TICKS}`);
  let n = 0;
  let prevDay = -1;

  while (running && n < MAX_TICKS) {
    const state = await getOrInitWorldState();

    // ---- real IST clock drives time of day, sky, pace context, and theme ----
    const tick = state.tickCount + 1;
    const inWorldDate = nowIST();

    // ---- sleep pass: consolidate the day at real IST midnight ----
    const day = Math.floor(inWorldDate.getTime() / 86400000);
    if (SLEEP_IN_WORKER && prevDay >= 0 && day > prevDay) {
      const job = consolidate()
        .then((r) => console.log(`[worker]   ↳ sleep pass: ${JSON.stringify(r)}`))
        .catch(() => {})
        .finally(() => inflight.delete(job));
      inflight.add(job);
    }
    prevDay = day;

    // ---- perceive: real senses (cached weather + computed moon), off the hot timer ----
    const freshWeather = await getWeather(state.lat, state.lon);
    if (freshWeather) lastWeather = freshWeather;
    const senses: Senses = {
      weather: freshWeather ?? lastWeather, // never blank the sky on a single fetch miss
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
      ticksPerDay: Math.max(1, Math.round(1440 / WORLD_MIN_PER_TICK)),
      mock: process.env.MOCK_SIGNAL,
    });
    const beatChoice = chooseBeat(signals, state, tick);

    // ---- audience steering: the leading vote for the city he's arriving at ----
    const votedTarget = await topVote(state.toCity);

    // ---- hot path: pure compute, timed against the liveness budget ----
    const t0 = performance.now();
    const result = runTick(state, inWorldDate, senses, beatChoice.event, leg, votedTarget, {
      ...DEFAULT_TICK_CONFIG,
      minutesPerTick: WORLD_MIN_PER_TICK, // keep pace in sync with the in-world clock
    });
    const hotMs = Math.round(performance.now() - t0);

    // ---- cold tier: a postcard at milestones; dreams stubbed on CPU ----
    const beat = beatChoice.event;
    // an arrival is a milestone even when he's low-energy ("struggling" masks the
    // arriving intent) — detect it from the leg change, not the intent label.
    const arrivedNow = result.next.fromCity !== state.fromCity;
    const milestone = arrivedNow || (beat ? beat.score >= 0.6 : false);
    const pCtx = {
      city: result.perceive.city,
      partOfDay: result.perceive.partOfDay,
      weather: result.perceive.weather,
      tempC: result.perceive.tempC,
      totalKm: result.next.totalKm,
      mood: result.decide.mood,
    };
    const hands = milestone ? renderPostcard(pCtx) : null;
    const dreams = beat?.beat === "stakes" ? { note: "a dream reel would render here on a GPU" } : null;

    const event = await commitTick(result, hotMs, {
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

    // ---- votes: open a "where next?" poll for the city he's now heading to ----
    if (state.poll?.forCity !== result.next.toCity) {
      const forCity = result.next.toCity;
      const cands = nearestCandidates(forCity, {
        visited: result.next.visited,
        questTarget: result.next.quest?.targetCity ?? null,
        k: 3,
      });
      // open immediately with grounded notes (votable at once), then LLM-enrich the pitches
      await setPoll({
        forCity,
        candidates: cands.map((c) => ({ city: c, pitch: cityByName(c)?.note ?? "", source: "note" })),
        openedTick: result.next.tickCount,
      });
      const pj = pitchCandidates(cands)
        .then((p) => enrichPoll(forCity, p))
        .catch(() => {})
        .finally(() => inflight.delete(pj));
      inflight.add(pj);
      console.log(`[worker]   ↳ poll @ ${forCity}: ${cands.join(", ")}`);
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
          if (eyes) {
            await attachEyes(event.seq, eyes);
            console.log(`[worker]   ↳ eyes ${event.seq}: ${eyes.observation}`);
          }
        })
        .catch(() => {})
        .finally(() => inflight.delete(job));
      inflight.add(job);
    }
    n += 1;
    const beatTag = beatChoice.event ? ` BEAT:${beatChoice.event.beat}(${beatChoice.event.score})` : "";
    const gen = result.decide.route.includes("voice") ? " gen=voice→llm?" : " gen=template";
    console.log(
      `[worker] tick ${event.seq} (#${result.next.tickCount}) ${result.perceive.clock} ${result.decide.intent} ` +
        `${state.fromCity}→${state.toCity}[${leg.source}] @ ${result.perceive.city} ` +
        `${result.act.speedKmh}km/h ${result.act.traffic} eta=${result.act.etaMin ?? "-"}m ` +
        `e=${result.act.energy} mood=${result.decide.mood}${beatTag}${gen} hot=${hotMs}ms :: ${result.act.storyTemplate}`,
    );

    // ---- memory: distil a place fact on arrival (async, embedded for recall) ----
    if (result.decide.intent === "arriving") {
      const wp = cityByName(result.perceive.city);
      const factText = wp
        ? `Elango visited ${wp.name} — ${wp.note}`
        : `Elango passed through ${result.perceive.city}`;
      const fact = rememberFact({ subject: "place", text: factText, salience: 0.6, sourceSeq: event.seq })
        .catch(() => false)
        .finally(() => inflight.delete(fact));
      inflight.add(fact);
    }

    // ---- warm tier: fan out the Voice organ, gated by the budget guard ----
    if (
      result.decide.route.includes("voice") &&
      voiceCount < VOICE_LIMIT &&
      budget.allow(result.decide.spend)
    ) {
      budget.record();
      voiceCount += 1;
      const job = narrate(result)
        .then(async (voice) => {
          if (voice) {
            await attachVoice(event.seq, voice);
            console.log(`[worker]   ↳ voice ${event.seq} (${voice.ms}ms): ${voice.text}`);
          }
        })
        .catch(() => {})
        .finally(() => inflight.delete(job));
      inflight.add(job);
    }

    if (n < MAX_TICKS) await sleep(TICK_MS);
  }

  if (inflight.size) {
    console.log(`[worker] draining ${inflight.size} voice job(s)…`);
    await Promise.allSettled([...inflight]);
  }
  console.log(`[worker] stopped after ${n} ticks`);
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
