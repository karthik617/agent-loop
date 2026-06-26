/**
 * A keyless, time-of-day traffic model (Phase 13). OSRM gives free-flow road
 * times; this multiplies them by congestion so Elango actually crawls through the
 * morning/evening peaks and rolls on empty night roads. The factor is >= 1 when
 * slower than free-flow. Built behind a plain function so a live keyed feed could
 * replace it later with no other changes.
 */
export interface Traffic {
  factor: number; // multiply free-flow time by this (1 = free flow, 2 = half speed)
  label: string; // clear | light | moderate | heavy
}

export function trafficAt(hour: number): Traffic {
  let factor: number;
  if (hour >= 8 && hour < 10) factor = 1.7; // morning peak
  else if (hour >= 17 && hour < 20) factor = 1.9; // evening peak — the worst
  else if (hour >= 10 && hour < 17) factor = 1.25; // busy daytime
  else if (hour >= 20 && hour < 23) factor = 1.1; // easing evening
  else factor = 0.9; // night / pre-dawn — clear roads, slightly faster than nominal
  return { factor, label: labelFor(factor) };
}

function labelFor(factor: number): string {
  if (factor >= 1.7) return "heavy";
  if (factor >= 1.25) return "moderate";
  if (factor > 1) return "light";
  return "clear";
}
