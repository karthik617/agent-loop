/**
 * Procedural cast generation (Phase 15).
 *
 * The world's characters are generated from a SEED, not hardcoded — so CAST_SIZE
 * is just a number and every seed yields a different but coherent world, while a
 * fixed seed stays perfectly reproducible (the E2E pins one). Elango is the fixed
 * anchor; generated bots populate the world around him.
 *
 * Everything is drawn from curated pools via a seeded PRNG (no Math.random), so
 * results are always plausible and deterministic.
 */
import type { BotTraits, RelationKind } from "../db/schema";
import { CITIES } from "../journey/route";

/** Elango — the fixed anchor. Seeded into the `bot` table so the roster + per-bot
 *  persona work uniformly; his world_state row already exists from the single-bot era. */
export const ELANGO = {
  slug: "elango",
  name: "Elango",
  archetype: "wanderer",
  systemPrompt:
    "You are Elango: a warm, funny, observant Tamil man walking across Tamil Nadu, narrating his journey to viewers who watch and support him.",
  traits: {
    warmth: 0.9,
    humor: 0.85,
    courage: 0.7,
    restlessness: 0.95,
    dialect: "Tamil",
    interjection: "machan",
  } as BotTraits,
  voiceModel: "llama3.2:3b",
  color: "#f4a261",
  icon: "directions_walk",
  homeCity: "Chennai",
  startCity: "Chennai",
};

export interface GeneratedBot {
  slug: string;
  name: string;
  archetype: string;
  systemPrompt: string;
  traits: BotTraits;
  voiceModel: string;
  color: string;
  icon: string;
  homeCity: string;
  startCity: string;
}

export interface GeneratedRel {
  a: string;
  b: string;
  kind: RelationKind;
  bond: number;
  note: string;
}

// ---- curated pools -------------------------------------------------------

const NAMES_M = ["Arjun", "Ravi", "Karthik", "Suresh", "Vijay", "Murugan", "Senthil", "Bala", "Mani", "Gopal", "Anand", "Dinesh"];
const NAMES_F = ["Meena", "Kavya", "Priya", "Lakshmi", "Divya", "Anitha", "Revathi", "Janani", "Deepa", "Sangeetha", "Uma", "Nila"];

interface Archetype {
  key: string;
  icon: string; // Material Symbol glyph
  blurb: string; // persona fragment
  interjection?: string;
}

const ARCHETYPES: Archetype[] = [
  { key: "musician", icon: "music_note", blurb: "a street musician who busks for coins and dreams of a stage", interjection: "da" },
  { key: "nurse", icon: "volunteer_activism", blurb: "a nurse who cares for everyone and worries too much" },
  { key: "photographer", icon: "photo_camera", blurb: "a photographer chasing light and quiet moments", interjection: "semma" },
  { key: "fisherman", icon: "sailing", blurb: "a fisherman at home on the water, slow to anger" },
  { key: "student", icon: "school", blurb: "a restless student full of big questions", interjection: "machan" },
  { key: "merchant", icon: "storefront", blurb: "a shrewd, friendly merchant who knows everyone's business" },
  { key: "monk", icon: "self_improvement", blurb: "a wandering monk, calm and given to riddles" },
  { key: "performer", icon: "theater_comedy", blurb: "a brash street performer who loves a crowd", interjection: "ayya" },
  { key: "farmer", icon: "agriculture", blurb: "a farmer with soil under the nails and a long memory" },
  { key: "teacher", icon: "menu_book", blurb: "a patient teacher who explains the world to anyone" },
];

// contrast-safe accents that read on the dark glass UI (distinct hues)
const COLORS = ["#2ec4b6", "#ff6b6b", "#b39bff", "#ffd166", "#8aa0ff", "#5ad1a5", "#ff9f6e", "#7ec8ff", "#e58cc8", "#9ad36a"];
// A worldwide cast should sound worldwide, not all Tamil (Phase 22) — Elango stays the
// Tamil anchor (his own ELANGO.traits), but generated characters draw from a global set.
const INTERJECTIONS = ["machan", "aiyo", "yaar", "wallah", "che", "mate", "oye", "eh", "habibi", "hombre"];
const DIALECTS = [
  "Chennai Tamil", "Bombay Hindi", "Lagos English", "Cairo Arabic", "Lisbon Portuguese",
  "Mexico City Spanish", "Bangkok Thai", "Glaswegian", "New Orleans English", "Nairobi Swahili",
];

// deeper persona colour (Phase 16) — sampled so each bot has a backstory, a dream, a quirk
const ORIGINS = [
  "grew up poor by the sea and left home young",
  "come from a big, loud family in the old town",
  "were raised by a grandmother who told endless stories",
  "ran away from a steady job to wander",
  "studied hard, then chose the open road instead",
  "lost someone dear and travel to forget",
  "inherited a restless streak from a sailor parent",
];
const GOALS = [
  "to find a long-lost sibling somewhere out there",
  "to one day play on a real stage",
  "to photograph a sunrise on every coast",
  "to taste the best street food in every city",
  "to finally outdo an old rival",
  "to send enough money home to matter",
  "to find a little peace and a place to belong",
  "to see snow for the very first time",
];
const QUIRKS = [
  "hum old film songs when nervous",
  "never travel without a flask of strong coffee",
  "stop to talk to every stray dog",
  "collect bus and train tickets",
  "are always running a little late",
  "quote poetry at odd moments",
  "haggle for absolutely everything",
  "keep a tiny notebook of strangers' names",
];
const SPEECH = [
  "warm and rambling",
  "clipped and dry",
  "soft-spoken and poetic",
  "loud and theatrical",
  "shy, then suddenly funny",
];

/** Deterministic PRNG (mulberry32) — same seed → same stream. */
export function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(rng: () => number, arr: T[]): T => arr[Math.floor(rng() * arr.length) % arr.length];
const round2 = (n: number) => Math.round(n * 100) / 100;

function slugify(name: string, taken: Set<string>): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "");
  let slug = base;
  let i = 2;
  while (taken.has(slug)) slug = `${base}${i++}`;
  taken.add(slug);
  return slug;
}

interface PersonaExtras {
  origin: string;
  goal: string;
  quirk: string;
  speech: string;
}

function personaFor(name: string, arche: Archetype, traits: BotTraits, home: string, x: PersonaExtras): string {
  const warmth = traits.warmth > 0.6 ? "warm and quick to laugh" : "reserved, warming slowly to people";
  const courage = traits.courage > 0.6 ? "bold" : "cautious, a little anxious";
  const humor = traits.humor > 0.6 ? "with a ready joke" : "dry and understated";
  return (
    `You are ${name}, ${arche.blurb}, from ${home}. You ${x.origin}. ` +
    `You are ${warmth}, ${courage}, ${humor}. Your dream is ${x.goal}. You ${x.quirk}. ` +
    `You speak ${traits.dialect}, in a voice that is ${x.speech}.`
  );
}

/** Generate `count` bots (excluding Elango) deterministically from `seed`. */
export function generateBots(count: number, seed: number): GeneratedBot[] {
  const rng = makeRng(seed);
  const takenSlugs = new Set<string>([ELANGO.slug]);
  const takenNames = new Set<string>([ELANGO.name]);
  const out: GeneratedBot[] = [];

  for (let i = 0; i < count; i++) {
    const female = rng() < 0.5;
    let name = pick(rng, female ? NAMES_F : NAMES_M);
    let guard = 0;
    while (takenNames.has(name) && guard++ < 24) name = pick(rng, female ? NAMES_F : NAMES_M);
    takenNames.add(name);

    const arche = pick(rng, ARCHETYPES);
    const traits: BotTraits = {
      warmth: round2(rng()),
      humor: round2(rng()),
      courage: round2(rng()),
      restlessness: round2(rng()),
      dialect: pick(rng, DIALECTS),
      interjection: arche.interjection ?? pick(rng, INTERJECTIONS),
    };
    const home = pick(rng, CITIES).name;
    // wanderers may start away from home; homebodies start at home
    const start = traits.restlessness > 0.55 ? pick(rng, CITIES).name : home;
    const color = COLORS[i % COLORS.length];
    const extras: PersonaExtras = {
      origin: pick(rng, ORIGINS),
      goal: pick(rng, GOALS),
      quirk: pick(rng, QUIRKS),
      speech: pick(rng, SPEECH),
    };

    out.push({
      slug: slugify(name, takenSlugs),
      name,
      archetype: arche.key,
      systemPrompt: personaFor(name, arche, traits, home, extras),
      traits,
      voiceModel: ELANGO.voiceModel,
      color,
      icon: arche.icon,
      homeCity: home,
      startCity: start,
    });
  }
  return out;
}

const SYMMETRIC: Record<string, boolean> = {
  friend: true, family: true, sibling: true, lover: true, partner: true, rival: true, colleague: true,
  parent: false, child: false,
};

function note(kind: RelationKind, a: string, b: string, city: string): string {
  switch (kind) {
    case "sibling": return `${a} and ${b} are siblings from ${city}`;
    case "lover":
    case "partner": return `${a} and ${b} are sweethearts`;
    case "rival": return `${a} and ${b} are old rivals`;
    case "family": return `${a} and ${b} are family`;
    case "colleague": return `${a} and ${b} worked together in ${city}`;
    default: return `${a} and ${b} are friends from ${city}`;
  }
}

/**
 * Wire a *coherent* relationship graph over [Elango, ...generated] — guaranteeing
 * the orchestrator always has material: at least a sibling, a friend and a lover
 * around Elango, plus (cast permitting) a rivalry and some family/colleague ties.
 */
export function generateRelationships(bots: GeneratedBot[], seed: number): GeneratedRel[] {
  const rng = makeRng(seed ^ 0x9e3779b9);
  const all = [ELANGO.slug, ...bots.map((b) => b.slug)];
  const cityOf = new Map<string, string>([[ELANGO.slug, ELANGO.homeCity], ...bots.map((b) => [b.slug, b.homeCity] as const)]);
  const edges: GeneratedRel[] = [];
  const seen = new Set<string>();

  const add = (a: string, b: string, kind: RelationKind, bond: number) => {
    if (a === b) return;
    const key = [a, b].sort().join("|") + ":" + kind;
    if (seen.has(key)) return;
    seen.add(key);
    const city = cityOf.get(a) ?? "Tamil Nadu";
    edges.push({ a, b, kind, bond: round2(bond), note: note(kind, a, b, city) });
    if (SYMMETRIC[kind]) edges.push({ a: b, b: a, kind, bond: round2(bond), note: note(kind, b, a, city) });
  };

  // anchor Elango to the first few generated bots with the headline relationships
  const anchorKinds: RelationKind[] = ["sibling", "friend", "lover"];
  bots.slice(0, 3).forEach((b, i) => add(ELANGO.slug, b.slug, anchorKinds[i], 0.6 + rng() * 0.3));

  // chain the rest into a coherent web, guaranteeing a rivalry + some family
  const rotation: RelationKind[] = ["friend", "family", "colleague", "rival"];
  for (let i = 1; i < all.length; i++) {
    const kind = rotation[(i - 1) % rotation.length];
    add(all[i - 1], all[i], kind, 0.4 + rng() * 0.4);
  }
  // ensure at least one rivalry exists even on a tiny cast
  if (all.length >= 3 && !edges.some((e) => e.kind === "rival")) {
    add(all[1], all[all.length - 1], "rival", 0.3 + rng() * 0.3);
  }

  return edges;
}

export interface GeneratedCast {
  bots: GeneratedBot[];
  relationships: GeneratedRel[];
}

export function generateCast(count: number, seed: number): GeneratedCast {
  const bots = generateBots(count, seed);
  const relationships = generateRelationships(bots, seed);
  return { bots, relationships };
}
