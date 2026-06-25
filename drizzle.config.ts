import { defineConfig } from "drizzle-kit";

// Schema/migrations land here from Phase 1 onward (tick_event, people, facts…).
export default defineConfig({
  dialect: "postgresql",
  schema: "./lib/db/schema.ts",
  out: "./drizzle",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "postgres://elango:elango@localhost:5433/elango",
  },
});
