/**
 * Run the sleep pass once (consolidate the day → diary, profile refresh, decay).
 * In production a scheduler runs this nightly; the worker can also trigger it at
 * the in-world midnight rollover.
 *   tsx --env-file-if-exists=.env scripts/sleep.mts
 */
import { consolidate } from "../lib/brain/sleep";
import { sql } from "../lib/db";

const report = await consolidate();
console.log("✓ sleep pass:", JSON.stringify(report));
await sql.end();
