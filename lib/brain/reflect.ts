/**
 * Reflection (Phase 23) — the cheapest path from "simulation" to "character"
 * (the Smallville lesson: observation → reflection → a higher-order belief that
 * changes behaviour). Once per in-world day, a character distils the moments they
 * lived into ONE standing belief or resolution, which the next day's narration
 * carries forward. Runs off the hot path, through the global Ollama gate, gated by
 * REFLECTION_OFFLINE; any failure leaves the belief untouched (degrades silently).
 */
import { recentEvents } from "./store";
import { generate, type Persona } from "../organs/voice";

const OFFLINE = process.env.REFLECTION_OFFLINE === "1";

const SYSTEM =
  "You distil a person's day into ONE short standing belief or resolution they carry forward — first person, plain and specific, the kind of thing that would quietly change what they do next. " +
  "Examples: 'I keep running out of money by the coast, so I'm done with the sea for a while.' / 'The road's kinder than I feared — I should trust strangers more.' " +
  "Output ONLY that single sentence — no preamble, no quotation marks.";

/** Distil a standing belief for a character from the day they just lived.
 *  Returns null when there isn't enough lived material, or when offline/failed. */
export async function reflectBelief(botId: string, persona: Persona, limit = 14): Promise<string | null> {
  if (OFFLINE) return null;
  const events = await recentEvents(80, botId).catch(() => []);
  const lines = events.filter((e) => e.voice?.text).map((e) => e.voice!.text).slice(-limit);
  if (lines.length < 3) return null; // not enough lived to reflect on yet

  const prompt =
    `${persona.systemPrompt}\n` +
    `Today you lived these moments:\n${lines.map((l) => `- ${l}`).join("\n")}\n` +
    `What ONE belief or resolution do you carry into tomorrow?`;

  const v = await generate(prompt, SYSTEM, persona.voiceModel, { numPredict: 60, temperature: 0.7 });
  return v?.text ?? null;
}
