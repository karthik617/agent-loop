/**
 * Apply Drizzle migrations from ./drizzle. Run after db:bootstrap (which enables
 * pgvector). Idempotent — Drizzle tracks applied migrations in its own table.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { loadEnv, env } from "../lib/env";

loadEnv();

const sql = postgres(env.databaseUrl(), { max: 1, onnotice: () => {} });

try {
  await migrate(drizzle(sql), { migrationsFolder: "./drizzle" });
  console.log("✓ migrations applied");
} finally {
  await sql.end();
}
