import { sql } from "../db";
import { embed } from "./embed";

export interface RankedFact {
  id: number;
  subject: string;
  text: string;
  salience: number;
  sim: number; // cosine similarity 0..1
  score: number; // combined rank
}

interface Row {
  id: number;
  subject: string;
  text: string;
  salience: number;
  created_at: string | Date;
  sim: number;
}

/**
 * Combine cosine similarity, salience, and recency into one rank (spec 02's
 * relevance × recency × salience). Pure, so it's unit-testable.
 */
export function rankFacts(rows: Row[], now: Date, k: number): RankedFact[] {
  return rows
    .map((r) => {
      const ageDays = (now.getTime() - new Date(r.created_at).getTime()) / 86400000;
      const recency = Math.max(0, 1 - ageDays / 30);
      const sim = Number(r.sim);
      const salience = Number(r.salience);
      const score = sim * 0.6 + salience * 0.25 + recency * 0.15;
      return { id: r.id, subject: r.subject, text: r.text, salience, sim, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

/**
 * Recall the most relevant facts for a query: embed it, pull the nearest by
 * cosine distance, then re-rank. Returns [] if embedding fails (degrade).
 */
export async function recall(query: string, k = 4): Promise<RankedFact[]> {
  const vec = await embed(query);
  if (!vec) return [];
  const lit = `[${vec.join(",")}]`;
  const rows = (await sql`
    SELECT id, subject, text, salience, created_at,
           1 - (embedding <=> ${lit}::vector) AS sim
    FROM semantic_fact
    ORDER BY embedding <=> ${lit}::vector
    LIMIT ${k * 4}
  `) as unknown as Row[];
  return rankFacts(rows, new Date(), k);
}
