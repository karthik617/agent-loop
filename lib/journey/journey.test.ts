import { describe, it, expect } from "vitest";
import { polylineKm, positionAlong, haversineKm } from "./geo";
import { chooseNextDestination, nearestCandidates } from "./destinations";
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

  it("lets the audience vote override quest and proximity (Phase 11)", () => {
    const next = chooseNextDestination("Chennai", {
      votedTarget: "Rameswaram",
      questTarget: "Madurai", // a quest is active…
      visited: [],
    });
    expect(next).toBe("Rameswaram"); // …but the vote wins
  });

  it("ignores an invalid voted target and falls back", () => {
    const next = chooseNextDestination("Chennai", { votedTarget: "Atlantis", questTarget: "Madurai" });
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

describe("nearestCandidates (the poll options)", () => {
  it("offers k nearby cities, never the current one", () => {
    const cands = nearestCandidates("Chennai", { visited: [], k: 3 });
    expect(cands).toHaveLength(3);
    expect(cands).not.toContain("Chennai");
    cands.forEach((c) => expect(CITIES.some((x) => x.name === c)).toBe(true));
  });

  it("always includes an active quest target so it can be voted up", () => {
    const cands = nearestCandidates("Chennai", { visited: [], questTarget: "Kanyakumari", k: 3 });
    expect(cands).toContain("Kanyakumari");
  });
});
