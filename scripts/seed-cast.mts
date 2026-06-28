/**
 * Seed a procedurally-generated cast around the Elango anchor (Phase 15).
 *
 *   tsx --env-file-if-exists=.env scripts/seed-cast.mts [--count N] [--seed S]
 *
 * Idempotent + deterministic: wipes the generated cast (everything but Elango)
 * and regenerates from the seed, so the same --seed always yields the same world.
 */
import { ne } from "drizzle-orm";
import { db, sql } from "../lib/db";
import { bot, botRelationship, worldState } from "../lib/db/schema";
import { ELANGO, generateCast } from "../lib/world/generate";
import { getOrInitBotState } from "../lib/brain/store";

function flag(name: string, fallback: number): number {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return Number(process.argv[i + 1]);
  return fallback;
}

const count = flag("count", Number(process.env.CAST_SIZE ?? 5));
const seed = flag("seed", 1);

const { bots, relationships } = generateCast(count, seed);

// ---- wipe the previous generated cast (keep Elango + his journey) ----
await db.delete(botRelationship); // regenerated below
await db.delete(worldState).where(ne(worldState.botId, ELANGO.slug));
await db.delete(bot).where(ne(bot.slug, ELANGO.slug));

// ---- upsert Elango into the registry (his world_state row already exists) ----
await db
  .insert(bot)
  .values({ ...ELANGO })
  .onConflictDoUpdate({
    target: bot.slug,
    set: { name: ELANGO.name, systemPrompt: ELANGO.systemPrompt, traits: ELANGO.traits, color: ELANGO.color, icon: ELANGO.icon },
  });

// ---- insert the generated bots + their world_state rows ----
for (const b of bots) {
  await db.insert(bot).values(b).onConflictDoUpdate({ target: bot.slug, set: b });
  await getOrInitBotState(b.slug); // seeds a world_state row at the bot's startCity
}

// ---- insert the relationship graph ----
if (relationships.length) {
  await db
    .insert(botRelationship)
    .values(relationships.map((r) => ({ a: r.a, b: r.b, kind: r.kind, bond: r.bond, note: r.note })))
    .onConflictDoNothing();
}

const names = [ELANGO.name, ...bots.map((b) => b.name)].join(", ");
console.log(`✓ seeded cast (count=${count} seed=${seed}): ${names}`);
console.log(`  ${relationships.length} relationship edges`);

await sql.end();
