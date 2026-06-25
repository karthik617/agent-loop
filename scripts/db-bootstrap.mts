/**
 * Phase 0 DB bootstrap: enable the pgvector extension.
 * Idempotent — safe to run on every boot. Drizzle migrations (Phase 1+) layer
 * real tables on top of this.
 */
import postgres from "postgres";
import { loadEnv, env } from "../lib/env";

loadEnv();

const sql = postgres(env.databaseUrl(), { max: 1, onnotice: () => {} });

try {
  await sql`CREATE EXTENSION IF NOT EXISTS vector`;
  const [{ extversion }] = await sql<{ extversion: string }[]>`
    SELECT extversion FROM pg_extension WHERE extname = 'vector'
  `;
  console.log(`✓ pgvector ready (v${extversion})`);
} finally {
  await sql.end();
}
