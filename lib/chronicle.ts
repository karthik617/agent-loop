/**
 * The Chronicle (Phase 24) — a character's saga assembled, read-only, from the real
 * events they've lived: their spoken lines, the people they met, the letters they sent,
 * the beats that befell them. No model call; it's the shareable artifact the
 * emergent-narrative crowd actually wants (the "Boatmurdered" lesson).
 */
import { getBot, relationshipsOf } from "./world/store";
import { recentEvents } from "./brain/store";
import type { TickEventRow } from "./db/schema";

export interface ChronicleMoment {
  seq: number;
  ts: string;
  clock: string | null;
  kind: string; // tick | encounter | message | world | chat
  city: string;
  text: string;
}

export interface ChronicleBot {
  slug: string;
  name: string;
  archetype: string;
  color: string;
  icon: string;
  homeCity: string;
  dream: string | null;
}

export interface Chronicle {
  bot: ChronicleBot | null;
  moments: ChronicleMoment[];
  relationships: { b: string; bName: string; kind: string; note: string | null }[];
}

const DREAM_RE = /Your dream is ([^.]+)\./;
const tsToIso = (ts: unknown): string =>
  ts instanceof Date ? ts.toISOString() : typeof ts === "string" ? ts : String(ts);

/** Assemble a character's chronicle, newest events scanned, kept in story order. */
export async function buildChronicle(botId: string, limit = 60): Promise<Chronicle> {
  const [bot, rows, rels] = await Promise.all([
    getBot(botId).catch(() => null),
    recentEvents(500).catch(() => [] as TickEventRow[]),
    relationshipsOf(botId).catch(() => []),
  ]);

  // resolve relationship partner names (best effort)
  const nameById = new Map<string, string>();
  await Promise.all(
    rels.map(async (r) => {
      if (nameById.has(r.b)) return;
      const b = await getBot(r.b).catch(() => null);
      nameById.set(r.b, b?.name ?? r.b);
    }),
  );

  const mine = rows.filter((e) => e.botId === botId || e.participants?.includes(botId));
  const moments: ChronicleMoment[] = [];
  for (const e of mine) {
    const real = e.voice?.text?.trim();
    let text: string | null = null;
    if (e.kind === "encounter" || e.kind === "message") text = e.act.storyTemplate;
    else if (real) text = real;
    else if (e.world?.text) text = e.world.text;
    if (!text) continue;
    moments.push({
      seq: e.seq,
      ts: tsToIso(e.ts),
      clock: e.perceive.clock ?? null,
      kind: e.kind,
      city: e.perceive.city,
      text,
    });
  }

  return {
    bot: bot
      ? {
          slug: bot.slug,
          name: bot.name,
          archetype: bot.archetype,
          color: bot.color,
          icon: bot.icon,
          homeCity: bot.homeCity,
          dream: bot.systemPrompt?.match(DREAM_RE)?.[1] ?? null,
        }
      : null,
    moments: moments.slice(-limit), // most recent `limit`, in chronological story order
    relationships: rels.map((r) => ({ b: r.b, bName: nameById.get(r.b) ?? r.b, kind: r.kind, note: r.note })),
  };
}
