/**
 * Elango's brain — the always-on tick loop.
 *
 * A standalone Node process (run via tsx) so the character keeps living
 * independently of the Next.js request lifecycle. Each tick runs the pure hot
 * path and persists one event + the advanced world state.
 *
 * Elango lives on his own accelerated clock so a full day/night cycle passes in
 * minutes (and the day/night branch is deterministic per tick for tests).
 *
 * Env:
 *   TICK_MS            tick interval (default 8000; spec target is 30–60s)
 *   MAX_TICKS          stop after N ticks (tests/demos; default: run forever)
 *   WORLD_START_HOUR   in-world hour at tick 0 (default 6 = dawn)
 *   WORLD_MIN_PER_TICK in-world minutes advanced per tick (default 20)
 */
import { performance } from "node:perf_hooks";
import { loadEnv } from "../lib/env";
import { sql } from "../lib/db";
import { getOrInitWorldState, commitTick } from "../lib/brain/store";
import { runTick, type Senses } from "../lib/brain/tick";
import { getWeather } from "../lib/perceive/weather";
import { moonPhase } from "../lib/perceive/sky";

loadEnv();

const TICK_MS = Number(process.env.TICK_MS ?? 8000);
const MAX_TICKS = process.env.MAX_TICKS ? Number(process.env.MAX_TICKS) : Infinity;
const WORLD_START_HOUR = Number(process.env.WORLD_START_HOUR ?? 6);
const WORLD_MIN_PER_TICK = Number(process.env.WORLD_MIN_PER_TICK ?? 20);

let running = true;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Deterministic in-world time for a given tick number. */
export function worldClock(tickCount: number): Date {
  const totalMin = WORLD_START_HOUR * 60 + tickCount * WORLD_MIN_PER_TICK;
  return new Date(2026, 0, 1, 0, totalMin); // minutes overflow into hours/days
}

async function main() {
  console.log(`[worker] starting — tick=${TICK_MS}ms maxTicks=${MAX_TICKS}`);
  let n = 0;

  while (running && n < MAX_TICKS) {
    const state = await getOrInitWorldState();

    // ---- perceive: real senses (cached weather + computed moon), off the hot timer ----
    const senses: Senses = {
      weather: await getWeather(state.lat, state.lon),
      moon: moonPhase(new Date()),
    };

    // ---- hot path: pure compute, timed against the liveness budget ----
    const t0 = performance.now();
    const result = runTick(state, worldClock(state.tickCount + 1), senses);
    const hotMs = Math.round(performance.now() - t0);

    const event = await commitTick(result, hotMs);
    n += 1;
    console.log(
      `[worker] tick ${event.seq} (#${result.next.tickCount}) ${result.decide.intent} @ ${result.perceive.city} ` +
        `e=${result.act.energy} w=${result.perceive.weather ?? "n/a"} hot=${hotMs}ms :: ${result.act.storyTemplate}`,
    );

    if (n < MAX_TICKS) await sleep(TICK_MS);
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
