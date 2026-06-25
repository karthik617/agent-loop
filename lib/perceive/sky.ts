/**
 * Computed ambient sky — moon phase. No network: a known new moon plus the
 * synodic month gives the phase for any date. Quiet texture per spec 03.
 */

const SYNODIC = 29.530588853; // days
const KNOWN_NEW_MOON = Date.UTC(2000, 0, 6, 18, 14) / 86400000; // days since epoch

export interface MoonInfo {
  phase: string;
  illumination: number; // 0..1
}

const PHASES = [
  "new moon",
  "waxing crescent",
  "first quarter",
  "waxing gibbous",
  "full moon",
  "waning gibbous",
  "last quarter",
  "waning crescent",
];

export function moonPhase(date: Date): MoonInfo {
  const days = date.getTime() / 86400000;
  const age = (((days - KNOWN_NEW_MOON) % SYNODIC) + SYNODIC) % SYNODIC;
  const frac = age / SYNODIC; // 0..1 through the cycle
  const idx = Math.floor(frac * 8 + 0.5) % 8;
  // illumination: 0 at new, 1 at full
  const illumination = (1 - Math.cos(2 * Math.PI * frac)) / 2;
  return { phase: PHASES[idx], illumination: Math.round(illumination * 100) / 100 };
}
