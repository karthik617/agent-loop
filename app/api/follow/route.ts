import { NextResponse } from "next/server";
import { ensureSession, sanitizeHandle } from "@/lib/identity";
import { setFollow } from "@/lib/people/people";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A viewer adopts a character to follow (Phase 21) — persisted to their durable
 *  session so the world greets them and the digest is scoped to that character. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { bot?: string; nickname?: string; handle?: string };
  const bot = (body.bot ?? "").trim();
  if (!bot) return NextResponse.json({ error: "no bot" }, { status: 400 });

  const sessionId = await ensureSession();
  const handle = sanitizeHandle(body.handle);
  const nickname = body.nickname?.trim().slice(0, 40) || null;

  const person = await setFollow(sessionId, handle, bot, nickname);
  return NextResponse.json({ ok: true, follows: person.followsBotId, nickname: person.nickname });
}
