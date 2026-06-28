/**
 * The Voice organ (warm tier). Turns a tick's situation into a line in a bot's
 * own voice via local Ollama. Streamed for responsiveness on CPU; the finished
 * text is attached to the event *after* the instant template (so it always
 * arrives late, never on the hot path). Any failure/timeout returns null —
 * the template line stands, and that silence reads as personality, not error.
 *
 * Phase 15: the persona is parameterized. narrate()/replyToChat() take an optional
 * Persona (defaulting to Elango); the worker threads each bot's persona in per-bot
 * narration, and bot-to-bot dialogue reuses the same generation core.
 */
import { ollama } from "../ollama";
import { withOllama } from "../ollama-gate";
import { env } from "../env";
import { WORK_THRESHOLD } from "../economy/profiles";
import type { Voice, BotTraits } from "../db/schema";
import type { TickResult } from "../brain/tick";

// Generous by design: every model call is serialized (lib/ollama-gate), so a line
// may take its time on CPU — that's fine, the user prefers a real, late line to an
// instant canned one. The timeout is only a safety cap on a genuinely hung stream.
const TIMEOUT_MS = Number(process.env.VOICE_TIMEOUT_MS ?? 90000);

/** A bot's voice identity — a subset of the bot registry row. */
export interface Persona {
  name: string;
  systemPrompt: string; // the character block (who they are)
  voiceModel?: string;
  traits?: BotTraits | null; // shapes their distinct cadence/dialect (Phase 22)
}

// Elango is the fixed anchor + the default persona for every legacy path.
const ELANGO_PERSONA = `You are Elango: a warm, funny, observant Tamil man wandering the world, sharing his journey with people who follow along.`;
// Universal FORMAT rules — *how* to speak, never what language or temperament. The
// part that makes a character distinct lives in voiceStyle(), so a worldwide cast no
// longer all sounds the same (Phase 22; the old STYLE forced Tamil-English on everyone).
const FORMAT = `Talk like a real human being, NOT an AI, narrator, or assistant — casual and a little imperfect, with contractions, half-thoughts, a sigh or a laugh, real feeling. First person, present tense, the way you'd actually say it out loud. No lists, no emojis, no markdown, no quotation marks. Never explain yourself, never be formal, and don't repeat the prompt back.`;

/** Per-character voice rules derived from a bot's traits so two characters never
 *  sound alike (Phase 22). Cadence + length come from temperament; the regional
 *  rhythm and a *sparing* interjection come from the bot itself, not a global default. */
export function voiceStyle(t?: BotTraits | null): string {
  if (!t) return "natural and easy, one or two short spoken sentences";
  const bits: string[] = [];
  if (t.warmth < 0.4 || t.humor < 0.35) bits.push("terse — clipped fragments, rarely more than eight words, no filler");
  else if (t.warmth > 0.7) bits.push("warm and talkative, a flowing sentence or two");
  else bits.push("one or two short spoken sentences");
  if (t.humor > 0.65) bits.push("quick with a wry, throwaway joke");
  if (t.courage < 0.4) bits.push("a little hesitant, sometimes trailing off mid-thought");
  if (t.restlessness > 0.7) bits.push("restless, darting between thoughts");
  if (t.dialect) bits.push(`your English carries the rhythm of ${t.dialect}`);
  if (t.interjection) bits.push(`you let slip "${t.interjection}" now and then, never overdone`);
  return bits.join("; ");
}

/** Build the system prompt for a persona (defaults to Elango). */
export function systemFor(persona?: Persona | null): string {
  const who = persona?.systemPrompt?.trim() || ELANGO_PERSONA;
  return `${who}\nYour voice: ${voiceStyle(persona?.traits)}.\n${FORMAT}`;
}

/** The voice model a persona uses, falling back to the env default. */
export function modelFor(persona?: Persona | null): string {
  return persona?.voiceModel || env.voiceModel();
}

/** The narration prompt for a world tick — grounded in the bot's current life state.
 *  `recentLines` are the bot's last few spoken lines so it doesn't repeat itself
 *  across a long stay (the thing that makes consecutive posts feel robotic). */
export function narrationPrompt(r: TickResult, recentLines: string[] = [], belief?: string | null): string {
  const p = r.perceive;
  const act = r.next?.currentActivity;
  let where: string;
  switch (r.decide.intent) {
    case "arriving":
      where = `You've just arrived in ${p.city}.`;
      break;
    case "exploring":
      where = `You're spending unhurried time in ${p.city}.`;
      break;
    case "working":
      where = `You're putting in a shift at your trade in ${p.city}, earning the coins that keep you on the road.`;
      break;
    case "deciding":
      where = `You're in ${p.city}, turning over in your mind where to head next — and whether your purse can carry you there.`;
      break;
    case "travelling":
    case "walking":
      // perceive.city is still the origin while in transit, so lean on the activity for
      // the destination + how they're getting there (avoids "walking near <origin>").
      where = act ? `You're on the move: ${act}.` : `You're crossing the distance, far from any city.`;
      break;
    case "resting":
      where = act && act.includes("road") ? `You're ${act}.` : `You're resting for the night near ${p.city}.`;
      break;
    default:
      where = `You're out on the road near ${p.city}.`;
  }
  const weather = p.weather ? ` The weather is ${p.weather}${p.tempC != null ? `, ${Math.round(p.tempC)}°C` : ""}.` : "";
  const clock = p.clock ? ` It's ${p.clock}.` : "";
  // a quiet money worry when the purse runs thin — the engine of a real, lived-in life
  const wallet = r.next?.wallet;
  const money = typeof wallet === "number" && wallet < WORK_THRESHOLD ? " Money is running thin, and it's on your mind." : "";
  const noRepeat = recentLines.length
    ? ` You recently said: ${recentLines.map((l) => `"${l}"`).join(" then ")}. Do NOT repeat those — notice a NEW detail, or how your mood has shifted since.`
    : "";
  // a standing belief from last night's reflection (Phase 23) quietly colours the day
  const conviction = belief ? ` Lately you've come to believe: "${belief}". Let it colour how you see this.` : "";
  return `${where}${weather}${clock} It's ${p.partOfDay}, and you feel ${r.decide.mood}.${money}${conviction} Say something fresh in your own voice about this moment.${noRepeat}`;
}

export interface ChatPromptOpts {
  handle: string;
  message: string;
  city?: string;
  mood?: string;
  memory?: string[];
  bond?: string;
  personSummary?: string;
  returning?: boolean;
  botName?: string; // when set, the viewer is addressing this specific bot
}

/** The reply prompt for a viewer's chat message, grounded in who they are. */
export function chatPrompt(opts: ChatPromptOpts): string {
  const here = opts.city ? ` You're near ${opts.city}` : " You're on the road";
  const mood = opts.mood ? `, feeling ${opts.mood}` : "";
  const recall = opts.memory && opts.memory.length ? ` You remember: ${opts.memory.join("; ")}.` : "";
  const who = opts.bond ? ` ${opts.handle} is a ${opts.bond} to you.` : "";
  const profile = opts.personSummary ? ` What you know about them: ${opts.personSummary}.` : "";
  const back = opts.returning
    ? ` They haven't visited in a while — welcome them back warmly by name.`
    : "";
  return (
    `A viewer named ${opts.handle} says to you: "${opts.message}".${here}${mood}.${who}${profile}${recall}${back} ` +
    `Reply directly to ${opts.handle} in your own voice, warm and brief.`
  );
}

/** Narrate a world tick (warm tier), in `persona`'s voice (defaults to Elango).
 *  `recentLines` keep consecutive lines from a long stay from sounding the same. */
export async function narrate(
  result: TickResult,
  persona?: Persona | null,
  recentLines: string[] = [],
  belief?: string | null,
): Promise<Voice | null> {
  // 140 tokens: enough for a couple of full, unhurried sentences so a life-grounded
  // line (travel, work, money) finishes its thought instead of truncating mid-word.
  return generate(narrationPrompt(result, recentLines, belief), systemFor(persona), modelFor(persona), { numPredict: 140 });
}

/** Reply to a viewer's chat message in a bot's voice, grounded in who they are. */
export async function replyToChat(
  opts: ChatPromptOpts & { persona?: Persona | null },
): Promise<Voice | null> {
  return generate(chatPrompt(opts), systemFor(opts.persona), modelFor(opts.persona));
}

/** Shared streamed-generation core: prompt → cleaned Voice, or null on failure.
 *  Serialized via the Ollama gate (one model call at a time on CPU); the timeout
 *  is applied INSIDE the gate so it measures generation, not time spent queued. */
export async function generate(
  prompt: string,
  system: string = systemFor(),
  model: string = env.voiceModel(),
  opts?: { numPredict?: number; temperature?: number; clean?: boolean },
): Promise<Voice | null> {
  return withOllama(async () => {
    const started = Date.now();
    try {
      // race the WHOLE streamed read against the cap — for stream:true the
      // generate() promise resolves at first byte, so the real work is the loop.
      const raw = await withTimeout(
        (async () => {
          const res = await ollama.generate({
            model,
            system,
            prompt,
            stream: true,
            options: { num_predict: opts?.numPredict ?? 80, temperature: opts?.temperature ?? 0.8, top_p: 0.9 },
          });
          let t = "";
          for await (const part of res) t += part.response;
          return t;
        })(),
        TIMEOUT_MS,
      );
      const text = opts?.clean === false ? raw.trim() : clean(raw);
      if (!text) return null;
      return { text, model, ms: Date.now() - started, source: "llm" };
    } catch {
      return null; // timeout / Ollama down / abort → degrade to the template line
    }
  });
}

function clean(s: string): string {
  return s
    .replace(/^["'\s]+|["'\s]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Reject if the underlying promise (an async iterator) takes too long to resolve. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, rej) => setTimeout(() => rej(new Error("voice timeout")), ms)),
  ]);
}
