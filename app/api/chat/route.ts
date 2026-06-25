import { NextResponse, after } from "next/server";
import { ensureSession, sanitizeHandle } from "@/lib/identity";
import { appendChat, attachVoice, currentState } from "@/lib/brain/store";
import { replyToChat } from "@/lib/organs/voice";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A viewer sends a message. We respond instantly with a hot warmup line, then
 * generate the real reply after the response flushes (`after`) and attach it as
 * a voice organ result — so it streams late into the shared feed for everyone.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { text?: string; handle?: string };
  const message = (body.text ?? "").trim().slice(0, 500);
  if (!message) {
    return NextResponse.json({ error: "empty message" }, { status: 400 });
  }

  const sessionId = await ensureSession();
  const handle = sanitizeHandle(body.handle);
  const event = await appendChat({ sessionId, handle, message });
  const state = await currentState();

  after(async () => {
    const voice = await replyToChat({
      handle,
      message,
      city: state?.city,
      mood: state?.mood,
    });
    if (voice) await attachVoice(event.seq, voice);
  });

  return NextResponse.json({ seq: event.seq, handle, warmup: event.act.storyTemplate });
}
