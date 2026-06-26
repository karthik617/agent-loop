/**
 * The Voice organ (warm tier). Turns a tick's situation into a line in Elango's
 * own voice via local Ollama. Streamed for responsiveness on CPU; the finished
 * text is attached to the event *after* the instant template (so it always
 * arrives late, never on the hot path). Any failure/timeout returns null —
 * the template line stands, and that silence reads as personality, not error.
 */
import { ollama } from "../ollama";
import { env } from "../env";
import type { Voice } from "../db/schema";
import type { TickResult } from "../brain/tick";

const TIMEOUT_MS = Number(process.env.VOICE_TIMEOUT_MS ?? 25000);

const SYSTEM = `You are Elango: a warm, funny, observant Tamil man walking across Tamil Nadu, narrating his journey to viewers who watch and support him.
Speak in first person, present tense. 1-2 short spoken sentences. Natural English with the odd Tamil word (machan, aiyo, semma). No emojis, no markdown, no quotation marks. Don't repeat the prompt back.`;

function promptFor(r: TickResult): string {
  const p = r.perceive;
  const where =
    r.decide.intent === "arriving"
      ? `You've just arrived in ${p.city}.`
      : r.decide.intent === "resting"
        ? `You're resting for the night near ${p.city}.`
        : `You're walking near ${p.city}.`;
  const weather = p.weather ? ` The weather is ${p.weather}${p.tempC != null ? `, ${Math.round(p.tempC)}°C` : ""}.` : "";
  return `${where}${weather} It's ${p.partOfDay}, and you feel ${r.decide.mood}. Say something in your own voice about this moment.`;
}

/** Narrate a world tick (warm tier). */
export async function narrate(result: TickResult): Promise<Voice | null> {
  return generate(promptFor(result));
}

/** Reply to a viewer's chat message in Elango's voice, grounded in who they are. */
export async function replyToChat(opts: {
  handle: string;
  message: string;
  city?: string;
  mood?: string;
  memory?: string[];
  bond?: string;
  personSummary?: string;
  returning?: boolean;
}): Promise<Voice | null> {
  const here = opts.city ? ` You're near ${opts.city}` : " You're on the road";
  const mood = opts.mood ? `, feeling ${opts.mood}` : "";
  const recall =
    opts.memory && opts.memory.length ? ` You remember: ${opts.memory.join("; ")}.` : "";
  const who = opts.bond ? ` ${opts.handle} is a ${opts.bond} to you.` : "";
  const profile = opts.personSummary ? ` What you know about them: ${opts.personSummary}.` : "";
  const back = opts.returning
    ? ` They haven't visited in a while — welcome them back warmly by name.`
    : "";
  const prompt =
    `A viewer named ${opts.handle} says to you: "${opts.message}".${here}${mood}.${who}${profile}${recall}${back} ` +
    `Reply directly to ${opts.handle} in your own voice, warm and brief.`;
  return generate(prompt);
}

/** Shared streamed-generation core: prompt → cleaned Voice, or null on failure. */
async function generate(prompt: string): Promise<Voice | null> {
  const model = env.voiceModel();
  const started = Date.now();
  try {
    const res = await withTimeout(
      ollama.generate({
        model,
        system: SYSTEM,
        prompt,
        stream: true,
        options: { num_predict: 80, temperature: 0.8, top_p: 0.9 },
      }),
      TIMEOUT_MS,
    );

    let text = "";
    for await (const part of res) {
      text += part.response;
    }
    text = clean(text);
    if (!text) return null;
    return { text, model, ms: Date.now() - started, source: "llm" };
  } catch {
    return null; // timeout / Ollama down / abort → degrade to the template line
  }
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
