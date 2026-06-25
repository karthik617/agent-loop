import { describe, it, expect, afterEach } from "vitest";
import { getWeather, weatherAside, type WeatherObs } from "./weather";
import { moonPhase } from "./sky";

afterEach(() => {
  delete process.env.MOCK_WEATHER;
});

describe("getWeather (MOCK_WEATHER)", () => {
  it("returns a deterministic mocked observation without network", async () => {
    process.env.MOCK_WEATHER = "thunderstorm:31";
    const obs = await getWeather(9.92, 78.11);
    expect(obs).not.toBeNull();
    expect(obs!.text).toBe("thunderstorm");
    expect(obs!.tempC).toBe(31);
    expect(obs!.notable).toBe(true);
  });

  it("treats extreme heat as notable even under clear skies", async () => {
    process.env.MOCK_WEATHER = "clear sky:39";
    const obs = await getWeather(9.92, 78.11);
    expect(obs!.notable).toBe(true);
  });
});

describe("weatherAside", () => {
  const mk = (o: Partial<WeatherObs>): WeatherObs => ({
    tempC: 30,
    code: 0,
    text: "clear sky",
    notable: false,
    isDay: true,
    windKmh: 5,
    ...o,
  });
  it("is silent on calm weather", () => {
    expect(weatherAside(mk({}))).toBe("");
    expect(weatherAside(null)).toBe("");
  });
  it("reacts to storms and heat", () => {
    expect(weatherAside(mk({ code: 95, notable: true }))).toMatch(/Thunder/);
    expect(weatherAside(mk({ tempC: 38, notable: true }))).toMatch(/heat/i);
  });
});

describe("moonPhase", () => {
  it("returns a labeled phase and 0..1 illumination", () => {
    const m = moonPhase(new Date(2026, 5, 25));
    expect(typeof m.phase).toBe("string");
    expect(m.illumination).toBeGreaterThanOrEqual(0);
    expect(m.illumination).toBeLessThanOrEqual(1);
  });
  it("calls the reference new moon 'new moon' with ~0 illumination", () => {
    const m = moonPhase(new Date(Date.UTC(2000, 0, 6, 18, 14)));
    expect(m.phase).toBe("new moon");
    expect(m.illumination).toBeLessThan(0.05);
  });
});
