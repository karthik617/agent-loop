import { Ollama } from "ollama";
import { env } from "@/lib/env";

/** Shared Ollama client (local, CPU). */
export const ollama = new Ollama({ host: env.ollamaHost() });

/** Names of models currently pulled into the local Ollama. */
export async function listModels(): Promise<string[]> {
  const res = await ollama.list();
  return res.models.map((m) => m.name);
}

/**
 * Health probe: is Ollama reachable, and which of the required models are present?
 * A model may be listed as "llama3.2:3b" or "llama3.2:3b-..."; match by prefix.
 */
export async function ollamaHealth(required: string[]): Promise<{
  ok: boolean;
  models: string[];
  missing: string[];
}> {
  try {
    const models = await listModels();
    const has = (want: string) =>
      models.some((m) => m === want || m.startsWith(want.split(":")[0] + ":"));
    const missing = required.filter((r) => !has(r));
    return { ok: true, models, missing };
  } catch {
    return { ok: false, models: [], missing: required };
  }
}
