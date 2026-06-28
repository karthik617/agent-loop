import { describe, it, expect } from "vitest";
import { voiceStyle, systemFor } from "./voice";
import type { BotTraits } from "../db/schema";

// Two deliberately opposite temperaments — the "read two lines blind, know who said
// which" test (Phase 22). The style each derives must be unmistakably different.
const terse: BotTraits = { warmth: 0.2, humor: 0.2, courage: 0.85, restlessness: 0.3, dialect: "Glaswegian", interjection: "mate" };
const chatty: BotTraits = { warmth: 0.9, humor: 0.85, courage: 0.7, restlessness: 0.9, dialect: "Chennai Tamil", interjection: "machan" };

describe("voiceStyle — distinct voices (Phase 22)", () => {
  it("derives clearly different styles from different traits", () => {
    const a = voiceStyle(terse);
    const b = voiceStyle(chatty);
    expect(a).not.toEqual(b);
    expect(a).toMatch(/terse|clipped/);
    expect(b).toMatch(/talkative|wry|restless/);
  });

  it("uses the bot's OWN dialect + interjection, never a hardcoded Tamil default", () => {
    const v = voiceStyle(terse);
    expect(v).toContain("Glaswegian");
    expect(v).toContain("mate");
    expect(v).not.toContain("machan");
  });

  it("systemFor embeds the persona block AND that character's voice", () => {
    const s = systemFor({ name: "Cora", systemPrompt: "You are Cora, a dock worker.", traits: terse });
    expect(s).toContain("You are Cora");
    expect(s).toContain("Glaswegian");
    expect(s).toMatch(/terse|clipped/);
    // the format rules no longer force Tamil words on a non-Tamil character
    expect(s).not.toContain("machan");
  });

  it("falls back to a neutral voice with no traits (legacy Elango path)", () => {
    expect(voiceStyle()).toMatch(/natural/);
    expect(systemFor()).toContain("Elango");
  });
});
