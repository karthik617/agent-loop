import { describe, it, expect } from "vitest";
import { runTick, DEFAULT_TICK_CONFIG, type TickResult, type Senses } from "./tick";
import type { WorldStateRow } from "../db/schema";
import { ROUTE } from "../journey/route";

function seed(overrides: Partial<WorldStateRow> = {}): WorldStateRow {
  const start = ROUTE[0];
  return {
    id: 1,
    legIndex: 0,
    progress: 0,
    lat: start.lat,
    lon: start.lon,
    city: start.name,
    mood: "content",
    energy: 100,
    wallet: 0,
    totalKm: 0,
    tickCount: 0,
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

  it("keeps the hot path output free of LLM/organ work (route empty, spend 0)", () => {
    const r = runTick(seed(), daytime);
    expect(r.decide.route).toEqual([]);
    expect(r.decide.spend).toBe(0);
    expect(r.perceive.weather).toBeNull();
  });

  it("marks an arrival when a waypoint is reached", () => {
    // start near the end of leg 0 so one tick crosses into Mahabalipuram
    const r = runTick(seed({ progress: 0.99 }), daytime);
    expect(r.decide.intent).toBe("arriving");
    expect(r.next.city).toBe(ROUTE[1].name);
    expect(r.decide.mood).toBe("delighted");
  });

  it("wraps the route so the journey never ends", () => {
    const s = seed({ legIndex: ROUTE.length - 1, progress: 0.999 });
    const r: TickResult = runTick(s, daytime);
    expect(r.next.legIndex).toBe(0); // wrapped back to the start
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

  it("wakes the Voice organ on arrival, stays silent on calm walking (Phase 3)", () => {
    const arrival = runTick(seed({ progress: 0.99 }), daytime);
    expect(arrival.decide.route).toContain("voice");

    // a plain walking tick with no mood change must not spend the warm tier
    const calm = runTick(seed({ mood: "content" }), daytime);
    expect(calm.decide.intent).toBe("walking");
    expect(calm.decide.route).toEqual([]);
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
