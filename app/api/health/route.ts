import { NextResponse } from "next/server";
import { dbHealth } from "@/lib/db";
import { ollamaHealth } from "@/lib/ollama";
import { REQUIRED_MODELS } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Phase 0 liveness probe. Healthy iff Postgres is up with pgvector installed,
 * Ollama is reachable, and the required models are pulled.
 */
export async function GET() {
  const [database, ollama] = await Promise.allSettled([
    dbHealth(),
    ollamaHealth(REQUIRED_MODELS),
  ]);

  const db =
    database.status === "fulfilled"
      ? database.value
      : { ok: false, vector: false, error: String(database.reason) };

  const ai =
    ollama.status === "fulfilled"
      ? ollama.value
      : { ok: false, models: [], missing: REQUIRED_MODELS };

  const ok = db.ok && "vector" in db && db.vector && ai.ok && ai.missing.length === 0;

  return NextResponse.json(
    { ok, db, ollama: ai, requiredModels: REQUIRED_MODELS },
    { status: ok ? 200 : 503 },
  );
}
