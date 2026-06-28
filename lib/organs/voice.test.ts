import { describe, it, expect, vi, afterEach } from "vitest";
import type { TickResult } from "../brain/tick";

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

const result: TickResult = {
  perceive: {
    lat: 9.9,
    lon: 78.1,
    city: "Madurai",
    partOfDay: "evening",
    weather: "thunderstorm",
    tempC: 30,
    moon: "full moon",
    memory: [],
  },
  decide: { mood: "delighted", intent: "arriving", route: ["voice"], spend: 0 },
  act: { movedKm: 12, energy: 80, wallet: 0, storyTemplate: "Reached Madurai!" },
  consumed: { energy: 0, rideKm: 0 },
  arrived: true,
  appliedDecision: false,
  next: {} as TickResult["next"],
};

async function* gen(parts: string[]) {
  for (const p of parts) yield { response: p };
}

describe("narrate", () => {
  it("streams Ollama tokens into a cleaned voice line", async () => {
    vi.doMock("../ollama", () => ({
      ollama: { generate: async () => gen(['"Aiyo, ', "Madurai ", 'at last, machan."']) },
    }));
    const { narrate } = await import("./voice");
    const v = await narrate(result);
    expect(v).not.toBeNull();
    expect(v!.text).toBe("Aiyo, Madurai at last, machan."); // quotes/whitespace cleaned
    expect(v!.model).toBeTruthy();
    expect(typeof v!.ms).toBe("number");
  });

  it("degrades to null when Ollama fails (template line stands)", async () => {
    vi.doMock("../ollama", () => ({
      ollama: {
        generate: async () => {
          throw new Error("ECONNREFUSED");
        },
      },
    }));
    const { narrate } = await import("./voice");
    expect(await narrate(result)).toBeNull();
  });

  it("returns null on empty generation", async () => {
    vi.doMock("../ollama", () => ({ ollama: { generate: async () => gen(["  "]) } }));
    const { narrate } = await import("./voice");
    expect(await narrate(result)).toBeNull();
  });

  it("replyToChat builds a viewer-addressed prompt and returns a voice line", async () => {
    let seenPrompt = "";
    vi.doMock("../ollama", () => ({
      ollama: {
        generate: async (opts: { prompt: string }) => {
          seenPrompt = opts.prompt;
          return gen(["Enna Arjun, ", "idli sambar today, machan!"]);
        },
      },
    }));
    const { replyToChat } = await import("./voice");
    const v = await replyToChat({ handle: "Arjun", message: "what are you eating?", city: "Madurai", mood: "delighted" });
    expect(v?.text).toBe("Enna Arjun, idli sambar today, machan!");
    expect(seenPrompt).toContain("Arjun");
    expect(seenPrompt).toContain("what are you eating?");
    expect(seenPrompt).toContain("Madurai");
  });
});
