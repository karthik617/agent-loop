import { describe, it, expect, vi, afterEach } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("pitchCandidates", () => {
  it("pitches each candidate via the LLM", async () => {
    vi.doMock("../ollama", () => ({
      ollama: { generate: async () => ({ response: "Semma temples there, machan — come see!" }) },
    }));
    const { pitchCandidates } = await import("./suggest");
    const out = await pitchCandidates(["Madurai", "Thanjavur"]);
    expect(out.map((o) => o.city)).toEqual(["Madurai", "Thanjavur"]);
    expect(out[0].pitch).toMatch(/temples/i);
  });

  it("falls back to the city's grounded note when the LLM is down", async () => {
    vi.doMock("../ollama", () => ({
      ollama: {
        generate: async () => {
          throw new Error("down");
        },
      },
    }));
    const { pitchCandidates } = await import("./suggest");
    const out = await pitchCandidates(["Madurai"]);
    expect(out[0].pitch).toMatch(/Meenakshi|temple/i); // Madurai's note
  });
});
