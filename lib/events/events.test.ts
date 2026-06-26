import { describe, it, expect } from "vitest";
import { threshold, novelty, storyScore, chooseBeat, type Signal } from "./engine";
import { nearestUpcoming } from "./almanac";
import type { WorldStateRow } from "../db/schema";

const strong: Signal = {
  source: "mock",
  key: "weather:thunderstorm",
  beat: "mood",
  text: "Thunder!",
  relevance: 1,
  salience: 0.9,
  shareability: 0.95,
  effect: { mood: "exhilarated", moodTicks: 4 },
};

const stateWith = (over: Partial<WorldStateRow>): WorldStateRow =>
  ({ beatHistory: [], lastBeatTick: 0, ...over }) as WorldStateRow;

describe("pacing math", () => {
  it("threshold is elevated right after a beat and relaxes", () => {
    expect(threshold(1, 1)).toBeGreaterThan(threshold(10, 1)); // just-fired vs long-calm
    expect(threshold(20, 1)).toBeCloseTo(0.18, 5); // fully relaxed → base
  });

  it("novelty is low for a just-seen signal and recovers over the window", () => {
    const hist = [{ key: "k", tick: 5 }];
    expect(novelty(hist, "k", 6)).toBeLessThan(0.3);
    expect(novelty(hist, "k", 20)).toBe(1);
    expect(novelty(hist, "unseen", 6)).toBe(1);
  });

  it("storyScore is the product of the four factors", () => {
    expect(storyScore(strong, 1)).toBeCloseTo(1 * 1 * 0.9 * 0.95, 5);
  });
});

describe("chooseBeat", () => {
  it("fires a strong signal from a calm state", () => {
    const { event } = chooseBeat([strong], stateWith({}), 1);
    expect(event).not.toBeNull();
    expect(event!.beat).toBe("mood");
  });

  it("suppresses the same signal immediately after it fired", () => {
    const after = chooseBeat([strong], stateWith({ lastBeatTick: 2, beatHistory: [{ key: strong.key, tick: 2 }] }), 3);
    expect(after.event).toBeNull(); // elevated bar + low novelty
  });

  it("paces: a constant strong signal fires only a few times over 20 ticks", () => {
    let state = stateWith({});
    let fires = 0;
    for (let tick = 1; tick <= 20; tick++) {
      const c = chooseBeat([strong], state, tick);
      if (c.event) fires++;
      state = stateWith({ lastBeatTick: c.lastBeatTick, beatHistory: c.beatHistory });
    }
    expect(fires).toBeGreaterThanOrEqual(1);
    expect(fires).toBeLessThanOrEqual(4); // punctuation, not noise
  });
});

describe("almanac", () => {
  it("finds the soonest upcoming festival", () => {
    const up = nearestUpcoming(new Date(2026, 0, 1)); // Jan 1 → Pongal (Jan 14)
    expect(up?.fest.name).toBe("Pongal");
    expect(up?.daysUntil).toBeGreaterThan(0);
  });
});
