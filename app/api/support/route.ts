import { NextResponse } from "next/server";
import { ensureSession, sanitizeHandle } from "@/lib/identity";
import { addPending, DEFAULT_BOT } from "@/lib/brain/store";
import { recordDeed } from "@/lib/people/people";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// What each gift does for Elango when the worker folds it in next tick.
const GIFTS = {
  coffee: { deed: "coffees", energy: 25, rideKm: 0, label: "filter coffee" },
  bus: { deed: "buses", energy: 8, rideKm: 40, label: "bus ride" },
  vote: { deed: "votes", energy: 3, rideKm: 0, label: "cheer" },
} as const;

type Gift = keyof typeof GIFTS;

/** A viewer supports Elango: queues the effect and credits their profile. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as {
    kind?: string;
    handle?: string;
    bot?: string;
  };
  const kind = body.kind as Gift;
  const gift = GIFTS[kind];
  if (!gift) {
    return NextResponse.json({ error: "unknown gift" }, { status: 400 });
  }

  const botId = new URL(req.url).searchParams.get("bot") ?? body.bot ?? DEFAULT_BOT;
  const sessionId = await ensureSession();
  const handle = sanitizeHandle(body.handle);

  const [person] = await Promise.all([
    recordDeed(sessionId, handle, gift.deed),
    addPending(botId, gift.energy, gift.rideKm),
  ]);

  return NextResponse.json({ ok: true, gift: gift.label, bond: person.bond, deeds: person.deeds });
}
