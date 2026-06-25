/**
 * The Scribe — off-the-critical-path LLM writing done in the sleep pass:
 * the nightly diary entry (in Elango's voice) and per-viewer profile summaries
 * (third-person notes). Both degrade to null if Ollama is unavailable.
 */
import { ollama } from "../ollama";
import { env } from "../env";

async function write(system: string, prompt: string, numPredict = 140): Promise<string | null> {
  try {
    const res = await ollama.generate({
      model: env.voiceModel(),
      system,
      prompt,
      options: { num_predict: numPredict, temperature: 0.7 },
    });
    const text = (res.response ?? "").replace(/\s+/g, " ").replace(/^["']|["']$/g, "").trim();
    return text || null;
  } catch {
    return null;
  }
}

export function summarizeDay(highlights: string[]): Promise<string | null> {
  if (!highlights.length) return Promise.resolve(null);
  return write(
    "You are Elango writing a short night-time diary entry. First person, warm, reflective, 2-3 sentences. No markdown, no lists.",
    `Here is what happened today:\n- ${highlights.join("\n- ")}\n\nWrite tonight's diary entry.`,
  );
}

export function summarizePerson(handle: string, messages: string[]): Promise<string | null> {
  if (!messages.length) return Promise.resolve(null);
  return write(
    "Summarize a viewer for Elango's memory in ONE short third-person sentence: who they are, what they talk about, their vibe. No markdown.",
    `Viewer handle: ${handle}\nTheir recent messages:\n- ${messages.join("\n- ")}\n\nOne-sentence summary:`,
    60,
  );
}
