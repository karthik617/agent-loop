import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { navigate, type NavigatorInput } from "./navigator";
import { cityByName } from "../journey/route";
import { WORK_THRESHOLD } from "../economy/profiles";

// The offline path is pure (no Ollama, no DB) — it exercises the deterministic
// fallback the world relies on whenever the decision model is unavailable.
beforeEach(() => {
  process.env.NAVIGATOR_OFFLINE = "1";
});
afterEach(() => {
  delete process.env.NAVIGATOR_OFFLINE;
});

function input(overrides: Partial<NavigatorInput> = {}): NavigatorInput {
  return {
    persona: { name: "Elango", systemPrompt: "You are Elango.", interjection: "machan" },
    fromCity: "Chennai",
    city: "Chennai",
    wallet: 150,
    energy: 90,
    mood: "content",
    dailyCost: 8,
    visited: ["Chennai"],
    candidateCities: ["Madurai", "Bengaluru", "Mumbai"],
    affinityByCity: {},
    pulls: [],
    votedTarget: null,
    questTarget: null,
    nowTick: 5,
    ...overrides,
  };
}

describe("navigator (offline fallback)", () => {
  it("makes a broke bot stop and work before travelling", async () => {
    const d = await navigate(input({ wallet: WORK_THRESHOLD - 5 }));
    expect(d.action).toBe("work");
    expect(d.model).toBe("fallback");
    expect(d.decidedAtTick).toBe(5);
  });

  it("picks a real, different city and an affordable transport when solvent", async () => {
    const d = await navigate(input({ wallet: 200 }));
    expect(d.action).toBe("travel");
    expect(d.targetCity).toBeTruthy();
    expect(cityByName(d.targetCity!)).toBeTruthy();
    expect(d.targetCity).not.toBe("Chennai");
    expect(["walk", "bus", "train", "flight", "boat"]).toContain(d.transport);
    expect(d.model).toBe("fallback");
  });

  it("honours the audience vote in the fallback steering", async () => {
    const d = await navigate(input({ wallet: 300, votedTarget: "Madurai" }));
    expect(d.action).toBe("travel");
    expect(d.targetCity).toBe("Madurai");
  });

  it("avoids returning to a place it didn't love", async () => {
    // Bengaluru is lukewarm (visited, low affinity) → it should not be chosen
    const d = await navigate(
      input({
        wallet: 300,
        visited: ["Chennai", "Bengaluru"],
        affinityByCity: { Bengaluru: { affinity: 0.2, visitCount: 1 } },
      }),
    );
    expect(d.action).toBe("travel");
    expect(d.targetCity).not.toBe("Bengaluru");
  });
});
