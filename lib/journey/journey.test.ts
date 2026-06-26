import { describe, it, expect } from "vitest";
import { polylineKm, positionAlong, haversineKm } from "./geo";
import { chooseNextDestination } from "./destinations";
import { CITIES } from "./route";

describe("polyline geometry", () => {
  const line = [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 1 },
    { lat: 0, lon: 2 },
  ];

  it("sums segment distances", () => {
    expect(polylineKm(line)).toBeCloseTo(haversineKm({ lat: 0, lon: 0 }, { lat: 0, lon: 2 }), 3);
  });

  it("interpolates by cumulative distance along the polyline", () => {
    const mid = positionAlong(line, 0.5);
    expect(mid.lon).toBeCloseTo(1, 3); // halfway is the middle vertex
    expect(positionAlong(line, 0).lon).toBe(0);
    expect(positionAlong(line, 1).lon).toBe(2);
  });
});

describe("chooseNextDestination", () => {
  it("honours an active quest/detour target", () => {
    const next = chooseNextDestination("Chennai", { questTarget: "Madurai", visited: [] });
    expect(next).toBe("Madurai");
  });

  it("never picks the city it's already in", () => {
    const next = chooseNextDestination("Chennai", { visited: [] });
    expect(next).not.toBe("Chennai");
    expect(CITIES.some((c) => c.name === next)).toBe(true);
  });

  it("prefers a nearby unvisited city over the current one", () => {
    // from Chennai, Mahabalipuram (~50km) should beat far-south Kanyakumari
    const next = chooseNextDestination("Chennai", { visited: [] });
    expect(next).not.toBe("Kanyakumari");
  });

  it("steers away from very recently visited cities", () => {
    const visited = ["Mahabalipuram"];
    const next = chooseNextDestination("Chennai", { visited });
    // Mahabalipuram was just visited → freshness penalised, another city wins
    expect(next).not.toBe("Mahabalipuram");
  });
});
