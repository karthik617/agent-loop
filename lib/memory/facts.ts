import { eq } from "drizzle-orm";
import { db } from "../db";
import { semanticFact } from "../db/schema";
import { embed } from "./embed";

/**
 * Store one distilled fact, embedded for recall. Deduped by exact text so the
 * same place-visit on a route loop doesn't pile up. Returns false if it already
 * existed or embedding failed (degrade quietly).
 */
export async function rememberFact(f: {
  subject: string;
  text: string;
  salience?: number;
  sourceSeq?: number;
}): Promise<boolean> {
  const existing = await db
    .select({ id: semanticFact.id })
    .from(semanticFact)
    .where(eq(semanticFact.text, f.text))
    .limit(1);
  if (existing.length) return false;

  const vec = await embed(f.text);
  if (!vec) return false;

  await db.insert(semanticFact).values({
    subject: f.subject,
    text: f.text,
    salience: f.salience ?? 0.5,
    embedding: vec,
    sourceSeq: f.sourceSeq,
  });
  return true;
}
