import { describe, it, expect, vi, afterEach } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules(); // drop the cached ./ollama singleton so the next doMock takes effect
});

describe("ollamaHealth", () => {
  it("matches required models by tag or family prefix", async () => {
    vi.doMock("ollama", () => ({
      Ollama: class {
        list = async () => ({
          models: [{ name: "llama3.2:3b" }, { name: "nomic-embed-text:latest" }],
        });
      },
    }));
    const { ollamaHealth } = await import("./ollama");
    const r = await ollamaHealth(["llama3.2:3b", "nomic-embed-text"]);
    expect(r.ok).toBe(true);
    expect(r.missing).toEqual([]);
  });

  it("reports missing models", async () => {
    vi.doMock("ollama", () => ({
      Ollama: class {
        list = async () => ({ models: [{ name: "llama3.2:3b" }] });
      },
    }));
    const { ollamaHealth } = await import("./ollama");
    const r = await ollamaHealth(["llama3.2:3b", "nomic-embed-text"]);
    expect(r.ok).toBe(true);
    expect(r.missing).toContain("nomic-embed-text");
  });

  it("returns not-ok when Ollama is unreachable", async () => {
    vi.doMock("ollama", () => ({
      Ollama: class {
        list = async () => {
          throw new Error("ECONNREFUSED");
        };
      },
    }));
    const { ollamaHealth } = await import("./ollama");
    const r = await ollamaHealth(["llama3.2:3b"]);
    expect(r.ok).toBe(false);
    expect(r.missing).toEqual(["llama3.2:3b"]);
  });
});
