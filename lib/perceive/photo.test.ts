import { describe, it, expect, vi, afterEach } from "vitest";
import { parseSummary, fetchImageBase64 } from "./photo";

afterEach(() => vi.restoreAllMocks());

describe("parseSummary", () => {
  it("prefers the thumbnail and builds a credit + page link", () => {
    const p = parseSummary(
      {
        title: "Madurai",
        thumbnail: { source: "https://img/thumb.jpg" },
        originalimage: { source: "https://img/full.jpg" },
        content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/Madurai" } },
      },
      "Madurai",
    );
    expect(p?.url).toBe("https://img/thumb.jpg");
    expect(p?.credit).toMatch(/Madurai.*Wikipedia/);
    expect(p?.pageUrl).toContain("/wiki/Madurai");
  });

  it("returns null when there's no image", () => {
    expect(parseSummary({ title: "Nowhere" }, "Nowhere")).toBeNull();
  });
});

describe("fetchImageBase64", () => {
  it("downloads and base64-encodes an image", async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    vi.stubGlobal("fetch", async () => ({ ok: true, arrayBuffer: async () => bytes.buffer }));
    const b64 = await fetchImageBase64("https://img/x.jpg");
    expect(b64).toBe(Buffer.from(bytes).toString("base64"));
  });

  it("returns null on a failed fetch", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: false }));
    expect(await fetchImageBase64("https://img/x.jpg")).toBeNull();
  });
});
