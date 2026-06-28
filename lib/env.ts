/**
 * Central env access. Server-only — never import from a client component.
 * Next.js loads .env automatically; standalone scripts call loadEnv() first.
 */

export const env = {
  databaseUrl: () => required("DATABASE_URL"),
  ollamaHost: () => process.env.OLLAMA_HOST ?? "http://localhost:11434",
  voiceModel: () => process.env.OLLAMA_VOICE_MODEL ?? "llama3.2:3b",
  embedModel: () => process.env.OLLAMA_EMBED_MODEL ?? "nomic-embed-text",
  // The reasoning brain for human-like life decisions (Phase 17). A stronger
  // small reasoner than the voice model; we trade latency for better judgement.
  decisionModel: () => process.env.OLLAMA_DECISION_MODEL ?? "qwen3:4b",
};

/** Models Phase 0 requires to be present for the health check to pass. */
export const REQUIRED_MODELS = [env.voiceModel(), env.embedModel(), env.decisionModel()];

function required(key: string): string {
  const v = process.env[key];
  if (!v) throw new Error(`Missing required env var: ${key}`);
  return v;
}

/** For standalone scripts (tsx) — Next.js does this on its own. */
export function loadEnv() {
  try {
    // Node 20.12+/21+: load .env into process.env without a dependency.
    (process as NodeJS.Process & { loadEnvFile?: (p?: string) => void }).loadEnvFile?.(".env");
  } catch {
    // .env absent is fine when vars are already exported.
  }
}
