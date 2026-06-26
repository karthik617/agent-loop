/**
 * Eyes organ (cold tier) — a vision-language model "looks" at an image and
 * reports what it sees. Behind a pluggable interface: on a GPU box you flip it on;
 * on CPU it's off by default (latency + no live photo pipeline). When enabled with
 * a small local VLM (moondream), it genuinely runs — see scripts/eyes-demo.mts.
 *
 *   EYES_ENABLED=1   turn the organ on
 *   EYES_MODEL=...   override the VLM (default: moondream)
 */
import { ollama, listModels } from "../ollama";
import type { Eyes } from "../db/schema";

const MODEL = process.env.EYES_MODEL ?? "moondream";

export function eyesEnabled(): boolean {
  return process.env.EYES_ENABLED === "1";
}

/** Off unless explicitly enabled AND the VLM is actually pulled. */
export async function eyesAvailable(): Promise<boolean> {
  if (!eyesEnabled()) return false;
  try {
    const models = await listModels();
    return models.some((m) => m === MODEL || m.startsWith(MODEL.split(":")[0] + ":"));
  } catch {
    return false;
  }
}

/** Caption a base64 image with the local VLM. Returns null on any failure. */
export async function observe(
  imageBase64: string,
  prompt = "Describe this scene in one vivid sentence.",
): Promise<Eyes | null> {
  try {
    const res = await ollama.generate({
      model: MODEL,
      prompt,
      images: [imageBase64],
      options: { num_predict: 60, temperature: 0.3 },
    });
    const observation = (res.response ?? "").replace(/\s+/g, " ").trim();
    return observation ? { observation, model: MODEL } : null;
  } catch {
    return null;
  }
}
