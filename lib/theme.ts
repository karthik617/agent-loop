/**
 * The dashboard's skin follows Elango's world: a full palette for the time of
 * day (IST), shifted by the weather. Pure so it's testable and shared. Returns
 * CSS values; the page applies them as custom properties with a slow transition
 * so the whole UI — background, accent, glass panels, map marker — visibly turns
 * from a warm dawn through bright noon to an indigo night, going cool and violet
 * when it rains or storms.
 */
export interface Theme {
  background: string; // full-page CSS gradient
  accent: string; // highlight colour (clock, dots) — same as `primary`, kept for back-compat
  primary: string; // accent driving buttons, links, route, marker
  onPrimary: string; // readable text/icon colour on top of `primary`
  glassBg: string; // translucent fill for glass panels (rgba)
  glassBorder: string; // glass panel hairline (rgba)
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

// per-time palette: a luminous accent (bright enough for ≥4.5:1 on the dark glass),
// the dark text that sits on it, and the rgb the glass panels are tinted toward.
interface Pal {
  primary: string;
  onPrimary: string;
  surface: [number, number, number];
}
const PALETTE: Record<string, Pal> = {
  dawn: { primary: "#ffb38a", onPrimary: "#3a1c08", surface: [30, 22, 34] }, // warm peach
  morning: { primary: "#8ed3f0", onPrimary: "#06283a", surface: [14, 26, 42] }, // soft sky
  afternoon: { primary: "#3ad6e6", onPrimary: "#042a30", surface: [12, 30, 46] }, // bright cyan
  evening: { primary: "#ff9d7a", onPrimary: "#3a160a", surface: [32, 20, 28] }, // sunset coral
  night: { primary: "#8aa0ff", onPrimary: "#0a1240", surface: [14, 18, 40] }, // indigo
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

function rgba([r, g, b]: [number, number, number], a: number): string {
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

export function themeFor(partOfDay: string, weather: string | null): Theme {
  const base = BASE[partOfDay] ?? BASE.night;
  const pal = PALETTE[partOfDay] ?? PALETTE.night;
  let stops = base;
  let primary = pal.primary;
  let onPrimary = pal.onPrimary;
  let surface = pal.surface;
  const w = weather ?? "";

  if (STORM.has(w)) {
    stops = ["#07070e", "#120e1d", "#1a1226"]; // dark, dramatic
    primary = "#b39bff"; // electric violet
    onPrimary = "#1a0d3a";
    surface = [16, 12, 28];
  } else if (WET.has(w)) {
    stops = ["#0a1822", "#10242f", "#0c1b26"]; // cool, rain-blue
    primary = "#6cc0e8"; // rain blue
    onPrimary = "#052433";
    surface = [12, 24, 32];
  } else if (FOG.has(w)) {
    stops = ["#1a1d22", "#24282e", "#1c2026"]; // muted grey
    primary = "#b8c2cc"; // cool grey
    onPrimary = "#1c2228";
    surface = [24, 26, 30];
  } else if (GREY.has(w)) {
    // greyer, slightly darker version of the time-of-day base + a desaturated accent
    stops = [blend(base[0], "#15171c", 0.45), blend(base[1], "#15171c", 0.45), blend(base[2], "#15171c", 0.45)];
    primary = blend(pal.primary, "#9aa3ad", 0.4);
    surface = [blendN(surface[0], 21, 0.4), blendN(surface[1], 23, 0.4), blendN(surface[2], 28, 0.4)];
  }

  const border: [number, number, number] = [surface[0] + 34, surface[1] + 38, surface[2] + 48];

  return {
    background: grad(stops),
    accent: primary,
    primary,
    onPrimary,
    glassBg: rgba(surface, 0.82),
    glassBorder: rgba(border, 0.5),
    mood: weather ? `${partOfDay} · ${weather}` : partOfDay,
  };
}

function blendN(a: number, b: number, t: number): number {
  return Math.round(a + (b - a) * t);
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
