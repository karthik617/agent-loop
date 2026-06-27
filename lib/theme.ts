/**
 * The dashboard's skin follows Elango's world: a base palette for the time of day
 * (IST), shifted by the weather. Pure so it's testable and shared. Returns CSS
 * values; the page applies them with a slow transition so the world visibly turns.
 */
export interface Theme {
  background: string; // full-page CSS gradient
  accent: string; // highlight colour (clock, dots)
  mood: string; // e.g. "evening · light rain"
}

// base gradients by part of day — kept dark enough that translucent cards stay readable
const BASE: Record<string, [string, string, string]> = {
  dawn: ["#241a33", "#3d2740", "#5a3a3a"],
  morning: ["#0b2138", "#123a57", "#0e2c45"],
  afternoon: ["#0d3a5e", "#0c2c4a", "#0a2236"],
  evening: ["#2e1a36", "#4a2433", "#5e2f2a"],
  night: ["#05060d", "#080c18", "#0a0f1f"],
};

// weather overrides — wet/stormy/foggy skies recolour the whole scene
const WET = new Set([
  "drizzle",
  "light drizzle",
  "heavy drizzle",
  "light rain",
  "rain",
  "heavy rain",
  "rain showers",
  "violent rain showers",
  "freezing rain",
]);
const FOG = new Set(["fog", "freezing fog"]);
const STORM = new Set(["thunderstorm", "thunderstorm with hail"]);
const GREY = new Set(["overcast", "mostly cloudy"]);

function grad([a, b, c]: [string, string, string]): string {
  return `linear-gradient(160deg, ${a} 0%, ${b} 55%, ${c} 100%)`;
}

const ACCENT: Record<string, string> = {
  dawn: "#f6a37b",
  morning: "#7ec8e3",
  afternoon: "#4a90d9",
  evening: "#ef6f53",
  night: "#7c8cff",
};

export function themeFor(partOfDay: string, weather: string | null): Theme {
  const base = BASE[partOfDay] ?? BASE.night;
  let stops = base;
  let accent = ACCENT[partOfDay] ?? ACCENT.night;
  const w = weather ?? "";

  if (STORM.has(w)) {
    stops = ["#07070e", "#120e1d", "#1a1226"]; // dark, dramatic
    accent = "#a78bfa";
  } else if (WET.has(w)) {
    stops = ["#0a1822", "#10242f", "#0c1b26"]; // cool, rain-blue
    accent = "#5eb0d6";
  } else if (FOG.has(w)) {
    stops = ["#1a1d22", "#24282e", "#1c2026"]; // muted grey
    accent = "#9aa3ad";
  } else if (GREY.has(w)) {
    // greyer, slightly darker version of the time-of-day base
    stops = [blend(base[0], "#15171c", 0.45), blend(base[1], "#15171c", 0.45), blend(base[2], "#15171c", 0.45)];
  }

  return {
    background: grad(stops),
    accent,
    mood: weather ? `${partOfDay} · ${weather}` : partOfDay,
  };
}

function blend(hex: string, with_: string, t: number): string {
  const a = parse(hex);
  const b = parse(with_);
  const m = (i: number) => Math.round(a[i] + (b[i] - a[i]) * t);
  return `#${[m(0), m(1), m(2)].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}
function parse(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
