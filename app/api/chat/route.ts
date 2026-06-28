import { NextResponse, after } from "next/server";
import { ensureSession, sanitizeHandle } from "@/lib/identity";
import { appendChat, attachVoice, currentState, DEFAULT_BOT } from "@/lib/brain/store";
import { replyToChat, type Persona } from "@/lib/organs/voice";
import { getBot } from "@/lib/world/store";
import { recall } from "@/lib/memory/recall";
import { recordChat } from "@/lib/people/people";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A viewer sends a message. We respond instantly with a hot warmup line, then
 * generate the real reply after the response flushes (`after`) and attach it as
 * a voice organ result — so it streams late into the shared feed for everyone.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as {
    text?: string;
    handle?: string;
    bot?: string;
  };
  const message = (body.text ?? "").trim().slice(0, 500);
  if (!message) {
    return NextResponse.json({ error: "empty message" }, { status: 400 });
  }

  // which bot is the viewer addressing? query ?bot wins, then body, else the anchor.
  const botId = new URL(req.url).searchParams.get("bot") ?? body.bot ?? DEFAULT_BOT;

  const sessionId = await ensureSession();
  const handle = sanitizeHandle(body.handle);

  // who is this? (creates/updates the profile, flags a long-absent returnee)
  const { person, returning } = await recordChat(sessionId, handle);

  // recall relevant facts so the reply is grounded in real shared history
  const memory = (await recall(message, 4)).map((f) => f.text);
  const event = await appendChat(botId, { sessionId, handle, message }, memory);
  const state = await currentState(botId);

  // reply in the ADDRESSED bot's own voice (Phase 22) — not always as Elango. The
  // bot table may be empty in single-bot/legacy runs, in which case persona stays
  // null and the default Elango voice is used, keeping Phase 4/5 e2e green.
  const bot = await getBot(botId).catch(() => null);
  const persona: Persona | null = bot
    ? { name: bot.name, systemPrompt: bot.systemPrompt, voiceModel: bot.voiceModel, traits: bot.traits }
    : null;

  after(async () => {
    const voice = await replyToChat({
      persona,
      botName: bot?.name,
      handle,
      message,
      city: state?.city,
      mood: state?.mood,
      memory,
      bond: person.bond,
      personSummary: person.summary || undefined,
      returning,
    });
    if (voice) await attachVoice(event.seq, voice);
  });

  return NextResponse.json({
    seq: event.seq,
    handle,
    warmup: event.act.storyTemplate,
    bond: person.bond,
    returning,
  });
}
