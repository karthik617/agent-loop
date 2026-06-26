/**
 * The Scout — when a "where next?" poll opens, the LLM pitches each nearby option
 * in Elango's voice: what it's known for and why a viewer should send him there.
 * Degrades to the city's static note if Ollama is unavailable.
 */
import { ollama } from "../ollama";
import { env } from "../env";
import { cityByName } from "../journey/route";

const SYSTEM = `You are Elango, a warm Tamil traveller. In ONE short, vivid sentence, pitch why a viewer should send you to a town next — its specialty and the draw. No markdown, no quotes, first person.`;

async function pitchOne(city: string): Promise<string> {
  const wp = cityByName(city);
  const note = wp?.note ?? "";
  if (process.env.SUGGEST_OFFLINE === "1") return note; // tests/demos: skip the LLM
  try {
    const res = await ollama.generate({
      model: env.voiceModel(),
      system: SYSTEM,
      prompt: `Pitch ${city} (known for ${note}). Why should they send me there next?`,
      options: { num_predict: 50, temperature: 0.8 },
    });
    const text = (res.response ?? "").replace(/\s+/g, " ").replace(/^["']|["']$/g, "").trim();
    return text || note || `${city} is worth a visit.`;
  } catch {
    return note || `${city} is worth a visit.`; // graceful: the grounded note stands
  }
}

/** Pitch each candidate city. Runs the LLM calls in parallel (off the hot path). */
export async function pitchCandidates(cities: string[]): Promise<{ city: string; pitch: string }[]> {
  return Promise.all(cities.map(async (city) => ({ city, pitch: await pitchOne(city) })));
}
