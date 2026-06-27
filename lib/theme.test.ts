import { describe, it, expect } from "vitest";
import { themeFor } from "./theme";

describe("themeFor", () => {
  it("changes the palette with the time of day", () => {
    const day = themeFor("afternoon", "clear sky");
    const night = themeFor("night", "clear sky");
    expect(day.background).not.toBe(night.background);
    expect(day.background).toMatch(/linear-gradient/);
  });

  it("recolours for weather (storm vs clear differ)", () => {
    const clear = themeFor("evening", "clear sky");
    const storm = themeFor("evening", "thunderstorm");
    expect(storm.background).not.toBe(clear.background);
    expect(storm.accent).not.toBe(clear.accent);
  });

  it("reports a mood label combining time + weather", () => {
    expect(themeFor("dawn", "light rain").mood).toBe("dawn · light rain");
    expect(themeFor("night", null).mood).toBe("night");
  });
});
