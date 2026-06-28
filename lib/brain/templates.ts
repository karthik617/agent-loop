import type { Waypoint } from "../journey/route";

export function partOfDay(hour: number): string {
  if (hour < 5) return "night";
  if (hour < 8) return "dawn";
  if (hour < 12) return "morning";
  if (hour < 16) return "afternoon";
  if (hour < 19) return "evening";
  return "night";
}

const WALKING: Record<string, string[]> = {
  dawn: [
    "First light on the road to {to}. The air's still cool — good walking weather.",
    "Roosters somewhere, mist on the paddy fields. {to} is still a way off.",
  ],
  morning: [
    "Steady steps toward {to}. The sun's climbing and so am I.",
    "A bus rattled past, kicked up dust. {to} ahead, machan.",
  ],
  afternoon: [
    "Midday heat shimmering off the tar. Pushing on to {to}.",
    "Found a neem tree's shade for a minute. Then back on the road to {to}.",
  ],
  evening: [
    "Long shadows now. {to} before dark, if my legs hold.",
    "Tea stalls lighting up along the way to {to}.",
  ],
  night: [
    "Walking under the stars toward {to}. Quiet, just crickets.",
    "The road to {to} is dark but the sky's wide open tonight.",
  ],
};

const ARRIVING = [
  "Reached {city}! {note}.",
  "Made it to {city} — {note}. My feet are singing.",
  "{city} at last. They say it's {note}.",
];

const RESTING = [
  "Rolled out my mat for the night near {city}. Resting these legs.",
  "Too dark to walk. Camped by {city}, listening to the night.",
];

const TRANSIT = [
  "In transit toward {to} — watching the world scroll by below.",
  "On the long way to {to}, somewhere over land and sea.",
  "Crossing oceans to reach {to}. Strange to be so far from home.",
];

// ---- the dwelling life (Phase 17): a visit is a real stay, not a flash ----
const EXPLORING = [
  "Wandering {city}, taking it all in — {note}.",
  "No rush today, machan. Just {city} and me.",
  "Found a quiet corner of {city} to call mine for now.",
  "Letting {city} unfold slowly. {note}.",
];
const WORKING = [
  "Earning my keep in {city} — coins don't fall from the sky, machan.",
  "Working the day through in {city}. The wallet was looking thin.",
  "A bit of honest work in {city} before the road calls again.",
];
const DECIDING = [
  "Sitting in {city}, wondering where the road goes next.",
  "Map in my head, tea in my hand — where to from {city}, machan?",
  "Restless in {city} now. Time to pick the next horizon.",
];

/** Deterministic pick — no RNG, so ticks are replayable. */
function pick<T>(arr: T[], seed: number): T {
  return arr[((seed % arr.length) + arr.length) % arr.length];
}

export function walkingLine(part: string, to: Waypoint, seed: number, interjection = "machan"): string {
  const lines = WALKING[part] ?? WALKING.morning;
  return pick(lines, seed).replaceAll("{to}", to.name).replaceAll("machan", interjection);
}

export function arrivingLine(city: Waypoint, seed: number): string {
  return pick(ARRIVING, seed).replaceAll("{city}", city.name).replaceAll("{note}", city.note);
}

export function restingLine(city: Waypoint, seed: number): string {
  return pick(RESTING, seed).replaceAll("{city}", city.name);
}

export function transitLine(to: Waypoint, seed: number): string {
  return pick(TRANSIT, seed).replaceAll("{to}", to.name);
}

export function exploringLine(city: Waypoint, seed: number, interjection = "machan"): string {
  return pick(EXPLORING, seed)
    .replaceAll("{city}", city.name)
    .replaceAll("{note}", city.note)
    .replaceAll("machan", interjection);
}

export function workingLine(city: Waypoint, seed: number, interjection = "machan"): string {
  return pick(WORKING, seed).replaceAll("{city}", city.name).replaceAll("machan", interjection);
}

export function decidingLine(city: Waypoint, seed: number, interjection = "machan"): string {
  return pick(DECIDING, seed).replaceAll("{city}", city.name).replaceAll("machan", interjection);
}

const WARMUP = [
  "Enna, {handle}!",
  "Sollu, {handle}…",
  "Ah, {handle} machan — one second…",
  "Yes yes, {handle}, let me think…",
];

/** Instant (hot) acknowledgement of a viewer; the real reply attaches as voice. */
export function warmupLine(handle: string, seed: number, interjection = "machan"): string {
  return pick(WARMUP, seed).replaceAll("{handle}", handle).replaceAll("machan", interjection);
}
