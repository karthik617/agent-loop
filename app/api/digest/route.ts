import { NextResponse } from "next/server";
import { currentSession } from "@/lib/identity";
import { getPerson } from "@/lib/people/people";
import { eventsSinceTime } from "@/lib/brain/store";
import { getBot } from "@/lib/world/store";
import type { TickEventRow } from "@/lib/db/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The "while you were away" recap (Phase 21) — a calm, server-authoritative summary
 * of what the character you follow did since your last visit. No model call; it's a
 * deterministic read over real events. Returns null when there's nothing to say, so
 * the front door never nags.
 */
export async function GET() {
  const sid = await currentSession();
  const person = sid ? await getPerson(sid) : null;
  if (!person?.followsBotId) return NextResponse.json({ digest: null });

  const since = new Date(person.lastSeen);
  const botId = person.followsBotId;
  // only worth a recap after a real gap away
  if (Date.now() - since.getTime() < 5 * 60 * 1000) {
    return NextResponse.json({ digest: null, follows: botId, nickname: person.nickname });
  }

  const bot = await getBot(botId).catch(() => null);
  const name = person.nickname || bot?.name || botId;
  const events = await eventsSinceTime(since, 300);
  const mine = events.filter((e) => e.botId === botId || e.participants?.includes(botId));

  return NextResponse.json({ digest: summarize(mine, botId, name), follows: botId, nickname: person.nickname });
}

function summarize(evs: TickEventRow[], botId: string, name: string): string | null {
  if (!evs.length) return null;
  const cities = [...new Set(evs.filter((e) => e.botId === botId).map((e) => e.perceive.city).filter(Boolean))];
  const encounters = evs.filter((e) => e.kind === "encounter").length;
  const messages = evs.filter((e) => e.kind === "message").length;

  const parts: string[] = [];
  if (cities.length) parts.push(`made it to ${cities[cities.length - 1]}`);
  if (encounters) parts.push(`crossed paths with ${encounters === 1 ? "someone" : `${encounters} others`}`);
  if (messages) parts.push(`traded ${messages === 1 ? "a message" : `${messages} messages`}`);
  if (!parts.length) return null;
  return `While you were away, ${name} ${parts.join(", ")}.`;
}
