import { describe, it, expect } from "vitest";
import { trafficAt } from "./traffic";

describe("trafficAt", () => {
  it("is heavy at the morning and evening peaks", () => {
    expect(trafficAt(9).label).toBe("heavy");
    expect(trafficAt(18).label).toBe("heavy");
    expect(trafficAt(18).factor).toBeGreaterThan(trafficAt(9).factor); // evening is worst
  });

  it("is clear and faster than nominal at night", () => {
    expect(trafficAt(3).label).toBe("clear");
    expect(trafficAt(3).factor).toBeLessThan(1);
  });

  it("is moderate in the busy daytime", () => {
    expect(trafficAt(13).label).toBe("moderate");
  });
});
