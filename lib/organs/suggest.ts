/**
 * The Scout — when a "where next?" poll opens, the LLM pitches each nearby option
 * in Elango's voice: what it's known for and why a viewer should send him there.
 * Degrades to the city's static note if Ollama is unavailable.
 */
import { ollama } from "../ollama";
import { withOllama } from "../ollama-gate";
import { env } from "../env";
import { cityByName } from "../journey/route";

const TIMEOUT_MS = Number(process.env.SUGGEST_TIMEOUT_MS ?? 60000);
const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error("suggest timeout")), ms))]);

const SYSTEM = `You are Elango, a warm Tamil traveller. In ONE short, vivid sentence, pitch why a viewer should send you to a town next — its specialty and the draw. No markdown, no quotes, first person.`;

import type { GenSource } from "../db/schema";

async function pitchOne(city: string): Promise<{ pitch: string; source: GenSource }> {
  const wp = cityByName(city);
  const note = wp?.note ?? `${city} is worth a visit.`;
  if (process.env.SUGGEST_OFFLINE === "1") return { pitch: note, source: "note" };
  try {
    const res = await withOllama(() =>
      withTimeout(
        ollama.generate({
          model: env.voiceModel(),
          system: SYSTEM,
          prompt: `Pitch ${city} (known for ${wp?.note ?? ""}). Why should they send me there next?`,
          options: { num_predict: 50, temperature: 0.8 },
        }),
        TIMEOUT_MS,
      ),
    );
    const text = (res.response ?? "").replace(/\s+/g, " ").replace(/^["']|["']$/g, "").trim();
    return text ? { pitch: text, source: "llm" } : { pitch: note, source: "note" };
  } catch {
    return { pitch: note, source: "note" }; // graceful: the grounded note stands
  }
}

/** Pitch each candidate city. Runs the LLM calls in parallel (off the hot path). */
export async function pitchCandidates(
  cities: string[],
): Promise<{ city: string; pitch: string; source: GenSource }[]> {
  return Promise.all(cities.map(async (city) => ({ city, ...(await pitchOne(city)) })));
}
