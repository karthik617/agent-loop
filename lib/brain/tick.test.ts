import { describe, it, expect } from "vitest";
import { runTick, DEFAULT_TICK_CONFIG, type TickResult, type Senses } from "./tick";
import type { WorldStateRow } from "../db/schema";
import { CITIES } from "../journey/route";

const FROM = "Chennai";
const TO = "Bengaluru"; // a short (~290km) walking leg — below the transit threshold

function seed(overrides: Partial<WorldStateRow> = {}): WorldStateRow {
  const start = CITIES[0];
  return {
    botId: "elango",
    id: 1,
    legIndex: 0,
    fromCity: FROM,
    toCity: TO,
    visited: [],
    progress: 0,
    lat: start.lat,
    lon: start.lon,
    city: start.name,
    mood: "content",
    energy: 100,
    wallet: 0,
    totalKm: 0,
    tickCount: 0,
    moodFlag: null,
    moodUntil: 0,
    lastBeatTick: 0,
    beatHistory: [],
    quest: null,
    pendingEnergy: 0,
    pendingRideKm: 0,
    needsHelp: false,
    peril: null,
    poll: null,
    belief: null,
    beliefDay: 0,
    // life FSM + economy/transport (Phase 17)
    lifeState: "TRAVELING",
    dwellUntilTick: 0,
    currentActivity: null,
    pendingDecision: null,
    decisionRequestedTick: 0,
    dailyCost: 8,
    incomePerTick: 0,
    workTicksLeft: 0,
    currentMode: "walk",
    lastTransport: null,
    lastDayBilled: 0,
    startedAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

const daytime = new Date(2026, 0, 1, 10, 0); // 10am
const night = new Date(2026, 0, 1, 2, 0); // 2am

describe("runTick", () => {
  it("advances along the route during the day and burns energy", () => {
    const r = runTick(seed(), daytime);
    expect(r.act.movedKm).toBeGreaterThan(0);
    expect(r.next.totalKm).toBeGreaterThan(0);
    expect(r.next.energy).toBeLessThan(100);
    expect(r.decide.intent).toBe("walking");
    expect(r.next.tickCount).toBe(1);
  });

  it("rests at night: no movement, energy recovers", () => {
    const r = runTick(seed({ energy: 50 }), night);
    expect(r.act.movedKm).toBe(0);
    expect(r.decide.intent).toBe("resting");
    expect(r.next.energy).toBeGreaterThan(50);
    expect(r.decide.mood).toBe("sleepy");
  });

  it("keeps the hot path pure — no LLM/organ work done in runTick itself (spend 0 on a calm tick)", () => {
    const r = runTick(seed(), daytime);
    expect(r.decide.route).toEqual(["voice"]); // every tick *wants* a voice (Phase 16); runTick itself does no LLM
    expect(r.decide.spend).toBe(0); // …but a calm tick is a low-value moment for the budget guard
    expect(r.perceive.weather).toBeNull();
  });

  it("marks an arrival and begins a real stay (Phase 17)", () => {
    // start near the end of the leg so one tick crosses into the destination city
    const r = runTick(seed({ progress: 0.999 }), daytime);
    expect(r.decide.intent).toBe("arriving");
    expect(r.next.city).toBe(TO);
    expect(r.decide.mood).toBe("delighted");
    expect(r.arrived).toBe(true);
    expect(r.next.lifeState).toBe("SETTLING"); // lingers, instead of zooming straight on
  });

  it("does not auto-pick a destination on arrival — it stays put for the navigator to decide (Phase 17)", () => {
    const r: TickResult = runTick(seed({ progress: 0.999 }), daytime);
    expect(r.next.fromCity).toBe(TO); // arrived city becomes the new origin
    expect(r.next.toCity).toBe(TO); // parked here — the navigator (LLM) chooses next, not the hot path
    expect(r.next.visited).toContain(TO);
    expect(r.next.progress).toBe(0);
    expect(r.next.dwellUntilTick).toBeGreaterThan(r.next.tickCount); // a stay window opened
  });

  it("applies a pending travel decision when deciding, honouring the chosen transport (Phase 17)", () => {
    const r = runTick(
      seed({
        lifeState: "DECIDING",
        city: TO,
        fromCity: TO,
        toCity: TO,
        wallet: 200,
        pendingDecision: {
          action: "travel",
          targetCity: "Madurai",
          transport: "train",
          reason: "off to see Madurai",
          decidedAtTick: 0,
          model: "qwen3:4b",
        },
      }),
      daytime,
    );
    expect(r.appliedDecision).toBe(true);
    expect(r.next.lifeState).toBe("TRAVELING");
    expect(r.next.toCity).toBe("Madurai");
    expect(r.next.currentMode).toBe("train");
  });

  it("paces by traffic + clock, and reports speed/ETA/time (Phase 13)", () => {
    const rush = runTick(seed(), new Date(2026, 0, 1, 18, 30)); // evening peak
    const midday = runTick(seed(), new Date(2026, 0, 1, 13, 0)); // lighter traffic
    expect(rush.act.speedKmh!).toBeLessThan(midday.act.speedKmh!); // jams slow him
    expect(rush.act.movedKm).toBeLessThan(midday.act.movedKm);
    expect(rush.act.traffic).toBe("heavy");
    expect(rush.act.etaMin).toBeGreaterThan(0);
    expect(rush.perceive.clock).toMatch(/· \d\d:\d\d IST$/);
  });

  it("forces a broke bot to work instead of travelling, even when it 'chose' to go (Phase 17)", () => {
    // the LLM may pick travel, but code enforces the money: too poor to leave → work first
    const r = runTick(
      seed({
        lifeState: "DECIDING",
        city: TO,
        fromCity: TO,
        toCity: TO,
        wallet: 10, // below WORK_THRESHOLD (25)
        pendingDecision: { action: "travel", targetCity: "Madurai", reason: "wanderlust", decidedAtTick: 0, model: "qwen3:4b" },
      }),
      daytime,
    );
    expect(r.next.lifeState).toBe("WORKING");
    expect(r.next.toCity).toBe(TO); // didn't leave — can't afford it yet
  });

  it("earns money while working, then moves to deciding once solvent (Phase 17)", () => {
    const r = runTick(
      seed({ lifeState: "WORKING", city: TO, fromCity: TO, toCity: TO, wallet: 10, incomePerTick: 12, dwellUntilTick: 100 }),
      daytime,
    );
    expect(r.next.wallet).toBeGreaterThan(10); // a day's honest work pays
    expect(r.decide.intent).toBe("working");
  });

  it("spends money and reports the mode while travelling by bus (Phase 17)", () => {
    const r = runTick(seed({ currentMode: "bus", wallet: 100 }), daytime);
    expect(r.act.mode).toBe("bus");
    expect(r.act.legCost!).toBeGreaterThan(0);
    expect(r.next.wallet).toBeLessThan(100); // the fare comes out of the wallet
  });

  it("charges living cost once when an in-world day rolls over (Phase 17)", () => {
    // tickCount 23 → tick 24 is in-world day 1 (24 ticks/day at 60 min/tick)
    const r = runTick(
      seed({ tickCount: 23, lifeState: "EXPLORING", dwellUntilTick: 1000, wallet: 100, dailyCost: 8, lastDayBilled: 0 }),
      daytime,
    );
    expect(r.next.lastDayBilled).toBe(1);
    expect(r.next.wallet).toBeCloseTo(92, 5); // 100 − 8 living cost
  });

  it("flies long ocean legs as fast transit — moving at night, no energy drain (Phase 16)", () => {
    const leg = {
      fromCity: "Chennai",
      toCity: "Tokyo",
      polyline: [
        { lat: 13.08, lon: 80.27 },
        { lat: 35.68, lon: 139.65 },
      ],
      km: 6000,
      durationSec: 0,
      source: "straight" as const,
    };
    const r = runTick(seed({ energy: 50, toCity: "Tokyo" }), night, undefined, null, leg);
    expect(r.decide.intent).toBe("travelling"); // not "resting", though it's 2am
    expect(r.act.movedKm).toBeGreaterThan(0); // transit presses on through the night
    expect(r.next.energy).toBeGreaterThanOrEqual(50); // you rest en route — no drain
    expect(r.act.storyTemplate).toMatch(/transit|Crossing|way to/i);
  });

  it("never drops below the energy floor", () => {
    const r = runTick(seed({ energy: 5.1 }), daytime);
    expect(r.next.energy).toBeGreaterThanOrEqual(DEFAULT_TICK_CONFIG.energyFloor);
  });

  it("folds real senses into perceive and the story line (Phase 2)", () => {
    const storm: Senses = {
      weather: { tempC: 38, code: 95, text: "thunderstorm", notable: true, isDay: true, windKmh: 12 },
      moon: { phase: "full moon", illumination: 1 },
    };
    const r = runTick(seed(), daytime, storm);
    expect(r.perceive.weather).toBe("thunderstorm");
    expect(r.perceive.tempC).toBe(38);
    expect(r.perceive.moon).toBe("full moon");
    expect(r.act.storyTemplate).toMatch(/Thunder/);
    expect(r.decide.mood).toBe("weary"); // 38°C is punishing
  });

  it("wakes the Voice organ on every tick — including calm walking (Phase 16)", () => {
    const arrival = runTick(seed({ progress: 0.999 }), daytime);
    expect(arrival.decide.route).toContain("voice");
    expect(arrival.decide.spend).toBeGreaterThan(0); // a big moment

    // a plain walking tick still speaks now (no canned line as the final word)…
    const calm = runTick(seed({ mood: "content" }), daytime);
    expect(calm.decide.intent).toBe("walking");
    expect(calm.decide.route).toContain("voice");
    expect(calm.decide.spend).toBe(0); // …though the budget guard rates it low
  });

  it("wakes the Voice organ when mood shifts (e.g. heat sets in)", () => {
    const hot: Senses = {
      weather: { tempC: 39, code: 0, text: "clear sky", notable: true, isDay: true, windKmh: 4 },
      moon: { phase: "new moon", illumination: 0 },
    };
    // previous mood was content; 39°C flips it to weary → a moment worth narrating
    const r = runTick(seed({ mood: "content" }), daytime, hot);
    expect(r.decide.mood).toBe("weary");
    expect(r.decide.route).toContain("voice");
  });

  it("folds an emergent mood beat into mood + story + route (Phase 7)", () => {
    const beat = {
      signalKey: "weather:thunderstorm",
      beat: "mood" as const,
      text: "Thunder splits the sky — Elango stands grinning, drenched and alive.",
      score: 0.8,
      effect: { mood: "exhilarated", moodTicks: 4 },
    };
    const r = runTick(seed(), daytime, undefined, beat);
    expect(r.act.storyTemplate).toBe(beat.text); // beat speaks for the tick
    expect(r.decide.mood).toBe("exhilarated"); // mood overridden
    expect(r.decide.route).toContain("voice");
    expect(r.next.moodFlag).toBe("exhilarated");
    expect(r.next.moodUntil).toBe(5); // tick 1 + 4
  });

  it("carries a mood beat forward, then lets it expire", () => {
    const carrying = seed({ moodFlag: "exhilarated", moodUntil: 3, tickCount: 1 });
    const r1 = runTick(carrying, daytime); // tick 2, still < 3
    expect(r1.decide.mood).toBe("exhilarated");
    const expiring = seed({ moodFlag: "exhilarated", moodUntil: 3, tickCount: 3 });
    const r2 = runTick(expiring, daytime); // tick 4, past 3 → back to normal
    expect(r2.decide.mood).not.toBe("exhilarated");
    expect(r2.next.moodFlag).toBeNull();
  });

  it("starts a quest beat and completes it on arrival at the target", () => {
    const questBeat = {
      signalKey: "festival:Pongal",
      beat: "quest" as const,
      text: "Pongal is 3 days away in Mahabalipuram — can I make it?",
      score: 0.6,
      effect: { questText: "Reach Mahabalipuram for Pongal", targetCity: TO, questDeadlineTick: 50 },
    };
    const started = runTick(seed(), daytime, undefined, questBeat);
    expect(started.next.quest?.targetCity).toBe(TO);

    // arriving at the target on a later tick completes the quest
    const arriving = seed({
      progress: 0.999,
      quest: { text: "Reach Mahabalipuram for Pongal", targetCity: TO, deadlineTick: 50 },
    });
    const done = runTick(arriving, daytime);
    expect(done.next.quest).toBeNull();
    expect(done.act.storyTemplate).toMatch(/in time/i);
  });

  it("folds a funded coffee into energy and reports it consumed (Phase 8)", () => {
    const r = runTick(seed({ energy: 20, pendingEnergy: 25 }), daytime);
    expect(r.consumed.energy).toBe(25);
    expect(r.next.energy).toBeGreaterThan(20); // 20 + 25 - walk cost
  });

  it("a funded bus adds distance without burning extra energy", () => {
    const walkOnly = runTick(seed({ energy: 80 }), daytime);
    const withBus = runTick(seed({ energy: 80, pendingRideKm: 40 }), daytime);
    expect(withBus.act.movedKm).toBeGreaterThan(walkOnly.act.movedKm);
    expect(withBus.next.energy).toBeCloseTo(walkOnly.next.energy, 5);
    expect(withBus.consumed.rideKm).toBe(40);
  });

  it("enters peril at low energy: desperate mood, help route, peril text", () => {
    const r = runTick(seed({ energy: 10 }), daytime);
    expect(r.next.needsHelp).toBe(true);
    expect(r.next.peril).toBeTruthy();
    expect(r.decide.mood).toBe("desperate");
    expect(r.decide.route).toContain("voice");
    expect(r.decide.spend).toBeGreaterThanOrEqual(0.7);
  });

  it("leaves peril once a gift restores energy", () => {
    const r = runTick(seed({ energy: 10, pendingEnergy: 30 }), daytime);
    expect(r.next.energy).toBeGreaterThan(15);
    expect(r.next.needsHelp).toBe(false);
  });

  it("stays calm and weather-silent when nothing is notable", () => {
    const calm: Senses = {
      weather: { tempC: 28, code: 0, text: "clear sky", notable: false, isDay: true, windKmh: 5 },
      moon: { phase: "new moon", illumination: 0 },
    };
    const r = runTick(seed(), daytime, calm);
    expect(r.perceive.weather).toBe("clear sky");
    expect(r.decide.mood).toBe("content");
    expect(r.act.storyTemplate).not.toMatch(/°C|Thunder|rain/i);
  });
});
