import { describe, it, expect } from "vitest";
import { makeBudget } from "./budget";

describe("budget guard", () => {
  it("blocks moments below the emotion threshold", () => {
    const b = makeBudget({ minEmotion: 0.25 });
    expect(b.allow(0.1)).toBe(false);
    expect(b.allow(0.5)).toBe(true);
  });

  it("enforces the hourly cap", () => {
    const t = 0;
    const b = makeBudget({ hourlyCap: 2, now: () => t });
    expect(b.allow(0.5)).toBe(true);
    b.record();
    expect(b.allow(0.5)).toBe(true);
    b.record();
    expect(b.allow(0.5)).toBe(false); // cap reached
  });

  it("frees budget as the hour rolls past", () => {
    let t = 0;
    const b = makeBudget({ hourlyCap: 1, now: () => t });
    b.record();
    expect(b.allow(0.5)).toBe(false);
    t = 60 * 60 * 1000 + 1; // an hour later
    expect(b.allow(0.5)).toBe(true);
    expect(b.spentLastHour()).toBe(0);
  });
});
