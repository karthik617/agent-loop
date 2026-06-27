/**
 * The dashboard's skin follows Elango's world and the clock. Daytime (dawn →
 * afternoon) is a LIGHT theme with warm/fresh tones and a light map; evening and
 * night flip to a calm DARK theme with a dark map. Weather tints the accent and
 * sky on top. Pure + testable; the page applies the tokens as CSS custom
 * properties with a slow transition so the whole UI turns with the day.
 */
export interface Theme {
  mode: "light" | "dark";
  background: string; // full-page CSS gradient
  accent: string; // = primary (kept for back-compat)
  primary: string;
  onPrimary: string;
  secondary: string;
  onSecondary: string;
  onSurface: string;
  onSurfaceVariant: string;
  surfaceContainer: string;
  outlineVariant: string;
  glassBg: string;
  glassBorder: string;
  vignette: string; // map depth shadow, lighter by day
  mapDark: boolean; // pick light vs dark basemap tiles
  mood: string;
}

type Mode = "light" | "dark";

interface TimeDef {
  mode: Mode;
  accent: string;
  bg: [string, string, string];
}
// Accents are picked to clear 4.5:1 — white text on the colour in light mode,
// near-black text on it in dark mode (see ON_PRIMARY below).
const TIME: Record<string, TimeDef> = {
  dawn: { mode: "light", accent: "#db2777", bg: ["#fff4ec", "#ffe7d8", "#ffd9c6"] }, // sunrise rose
  morning: { mode: "light", accent: "#0f766e", bg: ["#e9f6ff", "#f3fbff", "#fffdf6"] }, // fresh teal
  afternoon: { mode: "light", accent: "#2563eb", bg: ["#e8f1ff", "#f4f9ff", "#fffefb"] }, // bright azure
  evening: { mode: "dark", accent: "#ff8a5b", bg: ["#2a1626", "#46243a", "#5a2f2c"] }, // sunset coral
  night: { mode: "dark", accent: "#8aa0ff", bg: ["#070a16", "#0c1326", "#0a1020"] }, // indigo
};

const LIGHT = {
  onSurface: "#162133",
  onSurfaceVariant: "#516079",
  surfaceContainer: "#e7edf7",
  outlineVariant: "#cdd6e6",
  glassBg: "rgba(255, 255, 255, 0.74)",
  glassBorder: "rgba(86, 104, 136, 0.22)",
  vignette: "rgba(22, 33, 56, 0.1)",
  secondary: "#f59e0b",
  onSecondary: "#3a2400",
  onPrimary: "#ffffff",
  mapDark: false,
};
const DARK = {
  onSurface: "#dae2fd",
  onSurfaceVariant: "#9aa9c4",
  surfaceContainer: "#171f33",
  outlineVariant: "#283a55",
  glassBg: "rgba(19, 27, 46, 0.82)",
  glassBorder: "rgba(60, 74, 100, 0.5)",
  vignette: "rgba(6, 14, 32, 0.7)",
  secondary: "#ffc640",
  onSecondary: "#402d00",
  onPrimary: "#0b1326",
  mapDark: true,
};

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

export function themeFor(partOfDay: string, weather: string | null): Theme {
  const t = TIME[partOfDay] ?? TIME.night;
  const mode = t.mode;
  const n = mode === "light" ? LIGHT : DARK;
  let stops = t.bg;
  let accent = t.accent;
  const w = weather ?? "";

  if (STORM.has(w)) {
    accent = mode === "light" ? "#7c3aed" : "#b39bff";
    stops = mode === "light" ? ["#efeafe", "#f2effc", "#ece6fb"] : ["#07070e", "#120e1d", "#1a1226"];
  } else if (WET.has(w)) {
    accent = mode === "light" ? "#2563eb" : "#6cc0e8";
    stops = mode === "light" ? ["#e8f0fb", "#eef3fa", "#e7eef7"] : ["#0a1822", "#10242f", "#0c1b26"];
  } else if (FOG.has(w)) {
    accent = mode === "light" ? "#475569" : "#b8c2cc";
    stops = mode === "light" ? ["#eef1f5", "#f1f3f6", "#e9ecf1"] : ["#1a1d22", "#24282e", "#1c2026"];
  } else if (GREY.has(w)) {
    accent = blend(t.accent, mode === "light" ? "#64748b" : "#9aa3ad", 0.4);
    stops = [
      blend(t.bg[0], mode === "light" ? "#e4e7ec" : "#15171c", 0.4),
      blend(t.bg[1], mode === "light" ? "#e4e7ec" : "#15171c", 0.4),
      blend(t.bg[2], mode === "light" ? "#e4e7ec" : "#15171c", 0.4),
    ];
  }

  return {
    mode,
    background: grad(stops),
    accent,
    primary: accent,
    onPrimary: n.onPrimary,
    secondary: n.secondary,
    onSecondary: n.onSecondary,
    onSurface: n.onSurface,
    onSurfaceVariant: n.onSurfaceVariant,
    surfaceContainer: n.surfaceContainer,
    outlineVariant: n.outlineVariant,
    glassBg: n.glassBg,
    glassBorder: n.glassBorder,
    vignette: n.vignette,
    mapDark: n.mapDark,
    mood: weather ? `${partOfDay} · ${weather}` : partOfDay,
  };
}

function blend(hex: string, with_: string, ratio: number): string {
  const a = parse(hex);
  const b = parse(with_);
  const m = (i: number) => Math.round(a[i] + (b[i] - a[i]) * ratio);
  return `#${[m(0), m(1), m(2)].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}
function parse(hex: string): [number, number, number] {
  const num = parseInt(hex.slice(1), 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}
