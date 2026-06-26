import { NextResponse } from "next/server";
import { ensureSession, sanitizeHandle } from "@/lib/identity";
import { currentState, addVote, tally } from "@/lib/brain/store";
import { recordDeed } from "@/lib/people/people";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A viewer votes for where Elango should head next. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { city?: string; handle?: string };
  const city = (body.city ?? "").trim();
  const state = await currentState();
  const poll = state?.poll;
  if (!poll) return NextResponse.json({ error: "no open poll" }, { status: 409 });
  if (!poll.candidates.some((c) => c.city === city)) {
    return NextResponse.json({ error: "not a candidate" }, { status: 400 });
  }

  const sessionId = await ensureSession();
  const handle = sanitizeHandle(body.handle);
  await Promise.all([addVote(poll.forCity, city, sessionId), recordDeed(sessionId, handle, "votes")]);

  const votes = await tally(poll.forCity);
  return NextResponse.json({ ok: true, forCity: poll.forCity, votes });
}
