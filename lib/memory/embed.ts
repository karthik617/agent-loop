import { ollama } from "../ollama";
import { env } from "../env";

/** Embed text with the local embedding model. Returns null on failure (degrade). */
export async function embed(text: string): Promise<number[] | null> {
  try {
    const res = await ollama.embed({ model: env.embedModel(), input: text });
    return res.embeddings?.[0] ?? null;
  } catch {
    return null;
  }
}
