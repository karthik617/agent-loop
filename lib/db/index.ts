import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { env } from "../env";
import * as schema from "./schema";

/**
 * A single shared postgres.js connection pool. The brain (worker) and the web
 * layer both import this. `max` is modest — CPU box, not a fleet.
 */
const globalForDb = globalThis as unknown as { _sql?: ReturnType<typeof postgres> };

export const sql = globalForDb._sql ?? postgres(env.databaseUrl(), { max: 10 });
if (process.env.NODE_ENV !== "production") globalForDb._sql = sql;

export const db = drizzle(sql, { schema });

/** Liveness probe used by /api/health. Returns whether pgvector is installed. */
export async function dbHealth(): Promise<{ ok: boolean; vector: boolean }> {
  const [{ one }] = await sql<{ one: number }[]>`SELECT 1 AS one`;
  const ext = await sql<{ extname: string }[]>`
    SELECT extname FROM pg_extension WHERE extname = 'vector'
  `;
  return { ok: one === 1, vector: ext.length > 0 };
}
