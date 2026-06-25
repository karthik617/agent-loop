import { describe, it, expect, vi, afterEach } from "vitest";
import { rankFacts } from "./recall";

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("rankFacts", () => {
  const now = new Date("2026-06-25T00:00:00Z");

  it("ranks by similarity, salience, and recency combined", () => {
    const rows = [
      { id: 1, subject: "place", text: "low sim", salience: 0.9, created_at: now, sim: 0.2 },
      { id: 2, subject: "place", text: "high sim", salience: 0.5, created_at: now, sim: 0.95 },
    ];
    const ranked = rankFacts(rows, now, 2);
    expect(ranked[0].id).toBe(2); // high similarity wins overall
    expect(ranked[0].score).toBeGreaterThan(ranked[1].score);
  });

  it("penalizes stale facts via recency", () => {
    const old = new Date("2026-01-01T00:00:00Z"); // ~175 days old → recency 0
    const rows = [
      { id: 1, subject: "x", text: "fresh", salience: 0.5, created_at: now, sim: 0.6 },
      { id: 2, subject: "x", text: "stale", salience: 0.5, created_at: old, sim: 0.6 },
    ];
    const ranked = rankFacts(rows, now, 2);
    expect(ranked[0].id).toBe(1);
  });

  it("truncates to k", () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({
      id: i,
      subject: "x",
      text: `f${i}`,
      salience: 0.5,
      created_at: now,
      sim: i / 10,
    }));
    expect(rankFacts(rows, now, 3)).toHaveLength(3);
  });
});

describe("embed", () => {
  it("returns the first embedding vector", async () => {
    vi.doMock("../ollama", () => ({
      ollama: { embed: async () => ({ embeddings: [[0.1, 0.2, 0.3]] }) },
    }));
    const { embed } = await import("./embed");
    expect(await embed("hi")).toEqual([0.1, 0.2, 0.3]);
  });

  it("returns null on failure", async () => {
    vi.doMock("../ollama", () => ({
      ollama: {
        embed: async () => {
          throw new Error("down");
        },
      },
    }));
    const { embed } = await import("./embed");
    expect(await embed("hi")).toBeNull();
  });
});
