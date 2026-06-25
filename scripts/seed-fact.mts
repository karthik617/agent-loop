/**
 * Seed a semantic fact (dev/demo/tests).
 *   tsx --env-file-if-exists=.env scripts/seed-fact.mts <subject> <text> [salience]
 */
import { rememberFact } from "../lib/memory/facts";
import { sql } from "../lib/db";

const [subject, text, salience] = process.argv.slice(2);
if (!subject || !text) {
  console.error('usage: seed-fact <subject> "<text>" [salience]');
  process.exit(1);
}

const ok = await rememberFact({ subject, text, salience: salience ? Number(salience) : 0.7 });
console.log(ok ? `✓ remembered: ${text}` : `· already known (or embed failed): ${text}`);
await sql.end();
