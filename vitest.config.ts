import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["lib/**/*.test.ts", "tests/**/*.test.ts"],
    // postgres.js connects lazily, so a dummy URL lets db-importing modules load
    // for pure-function tests without ever opening a socket.
    env: { DATABASE_URL: "postgres://elango:elango@localhost:5433/elango" },
  },
});
