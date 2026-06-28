import { describe, it, expect } from "vitest";
import { generateCast, generateBots, ELANGO } from "./generate";
import { detectEncounters, type EncounterInput } from "./encounters";
import { parseDialogueLines } from "../organs/dialogue";

describe("cast generator", () => {
  it("is deterministic — same seed yields an identical cast", () => {
    const a = generateCast(5, 42);
    const b = generateCast(5, 42);
    expect(a).toEqual(b);
  });

  it("different seeds yield different casts", () => {
    const a = generateCast(5, 1).bots.map((x) => x.name).join(",");
    const b = generateCast(5, 2).bots.map((x) => x.name).join(",");
    expect(a).not.toEqual(b);
  });

  it("respects count and gives unique slugs + valid colours", () => {
    const { bots } = generateCast(6, 9);
    expect(bots).toHaveLength(6);
    expect(new Set(bots.map((b) => b.slug)).size).toBe(6);
    for (const b of bots) expect(b.color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("wires the headline relationships around Elango + a rivalry", () => {
    const { relationships } = generateCast(5, 3);
    const kinds = new Set(relationships.map((r) => r.kind));
    // anchored to Elango: sibling, friend, lover all present
    expect(kinds.has("sibling")).toBe(true);
    expect(kinds.has("friend")).toBe(true);
    expect(kinds.has("lover")).toBe(true);
    // a coherent web always includes at least one rivalry on a non-trivial cast
    expect(kinds.has("rival")).toBe(true);
    // every edge references a real bot (Elango or a generated slug)
    const slugs = new Set([ELANGO.slug, ...generateBots(5, 3).map((b) => b.slug)]);
    for (const r of relationships) {
      expect(slugs.has(r.a)).toBe(true);
      expect(slugs.has(r.b)).toBe(true);
    }
  });

  it("symmetric relationships are stored in both directions", () => {
    const { relationships } = generateCast(4, 11);
    for (const r of relationships.filter((x) => x.kind === "friend")) {
      expect(relationships.some((o) => o.a === r.b && o.b === r.a && o.kind === "friend")).toBe(true);
    }
  });
});

describe("detectEncounters", () => {
  const at = (botId: string, lat: number, lon: number, city: string): EncounterInput => ({
    botId,
    name: botId,
    lat,
    lon,
    city,
    mood: "content",
  });

  it("fires when two bots share a city", () => {
    const pairs = detectEncounters([at("a", 9.9, 78.1, "Madurai"), at("b", 9.9, 78.1, "Madurai")], 8);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].sameCity).toBe(true);
    expect(pairs[0].pair).toBe("a|b");
  });

  it("does not fire for bots far apart", () => {
    const pairs = detectEncounters([at("a", 13.0, 80.2, "Chennai"), at("b", 8.0, 77.5, "Kanyakumari")], 8);
    expect(pairs).toHaveLength(0);
  });

  it("fires on proximity within the radius even mid-leg", () => {
    const near = detectEncounters([at("a", 10.0, 78.0, "the road"), at("b", 10.02, 78.0, "the road")], 8);
    expect(near).toHaveLength(1);
    expect(near[0].sameCity).toBe(false);
  });

  it("canonicalises the pair key regardless of input order", () => {
    const p1 = detectEncounters([at("z", 9.9, 78.1, "Madurai"), at("a", 9.9, 78.1, "Madurai")], 8);
    expect(p1[0].pair).toBe("a|z");
  });
});

describe("parseDialogueLines", () => {
  it("splits newline-separated attributed lines", () => {
    const lines = parseDialogueLines("Meena: Hello machan.\nArjun: Aiyo, good to see you!", ["Meena", "Arjun"]);
    expect(lines).toHaveLength(2);
    expect(lines![0]).toEqual({ speaker: "Meena", text: "Hello machan." });
    expect(lines![1].speaker).toBe("Arjun");
  });

  it("recovers speakers run together on one line", () => {
    const lines = parseDialogueLines("Meena: Hi there. Arjun: Semma to see you.", ["Meena", "Arjun"]);
    expect(lines).toHaveLength(2);
    expect(lines![1].speaker).toBe("Arjun");
  });

  it("falls back to a single line when unattributed", () => {
    const lines = parseDialogueLines("They smiled and walked on together.", ["Meena", "Arjun"]);
    expect(lines).toHaveLength(1);
  });
});
