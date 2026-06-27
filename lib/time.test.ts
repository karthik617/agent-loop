import { describe, it, expect } from "vitest";
import { istWallClock, istLabel } from "./time";

describe("IST time", () => {
  it("reads a known instant as the IST wall clock", () => {
    // 2026-06-27 09:00 UTC == 14:30 IST (UTC+5:30)
    const ist = istWallClock(new Date("2026-06-27T09:00:00Z"));
    expect(ist.getHours()).toBe(14);
    expect(ist.getMinutes()).toBe(30);
  });

  it("formats a readable IST label", () => {
    const ist = istWallClock(new Date("2026-06-27T09:00:00Z"));
    expect(istLabel(ist)).toMatch(/· 14:30 IST$/);
    expect(istLabel(ist)).toMatch(/27 Jun/);
  });
});
