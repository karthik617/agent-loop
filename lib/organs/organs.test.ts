import { describe, it, expect, afterEach, vi } from "vitest";
import { renderPostcard, renderScenePng } from "./postcard";
import { encodePng } from "./png";

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  delete process.env.EYES_ENABLED;
});

const ctx = {
  city: "Madurai",
  partOfDay: "evening",
  weather: "thunderstorm",
  tempC: 29,
  totalKm: 312,
  mood: "delighted",
};

describe("postcard (hands)", () => {
  it("renders a self-contained SVG data URI naming the place", () => {
    const h = renderPostcard(ctx);
    expect(h.dataUri.startsWith("data:image/svg+xml")).toBe(true);
    expect(decodeURIComponent(h.dataUri)).toContain("Madurai");
    expect(h.caption).toContain("Madurai");
    expect(h.caption).toContain("thunderstorm");
  });

  it("escapes text so it can't break the SVG", () => {
    const h = renderPostcard({ ...ctx, city: "A & <B>" });
    expect(decodeURIComponent(h.dataUri)).toContain("A &amp; &lt;B&gt;");
  });
});

describe("png encoder", () => {
  it("emits a valid PNG signature and IHDR dimensions", () => {
    const buf = encodePng(8, 4, () => [10, 20, 30]);
    expect([...buf.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(buf.readUInt32BE(16)).toBe(8); // width
    expect(buf.readUInt32BE(20)).toBe(4); // height
  });

  it("renderScenePng produces a non-trivial image", () => {
    const png = renderScenePng(ctx, 64, 40);
    expect(png.length).toBeGreaterThan(50);
    expect([...png.subarray(0, 4)]).toEqual([137, 80, 78, 71]);
  });
});

describe("eyes (cold VLM)", () => {
  it("is unavailable by default on CPU (organ off → loop unaffected)", async () => {
    const { eyesAvailable, eyesEnabled } = await import("./eyes");
    expect(eyesEnabled()).toBe(false);
    expect(await eyesAvailable()).toBe(false);
  });

  it("stays unavailable when enabled but the model isn't pulled", async () => {
    process.env.EYES_ENABLED = "1";
    process.env.EYES_MODEL = "no-such-vlm";
    vi.doMock("../ollama", () => ({
      ollama: {},
      listModels: async () => ["llama3.2:3b", "moondream:latest"],
    }));
    const { eyesAvailable } = await import("./eyes");
    expect(await eyesAvailable()).toBe(false);
    delete process.env.EYES_MODEL;
  });
});
