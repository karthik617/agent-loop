/**
 * The sleep pass (spec 02). Runs off the critical path — nightly, or on demand —
 * and does the expensive thinking once for everyone: consolidate the day's
 * episodes into a diary entry, refresh each active viewer's profile summary, and
 * decay the bonds of those who've gone quiet.
 */
import { db } from "../db";
import { diary } from "../db/schema";
import { recentEvents, chatMessagesOf } from "./store";
import { activePeopleSince, decayBonds, setSummary } from "../people/people";
import { summarizeDay, summarizePerson } from "../organs/scribe";

export interface SleepReport {
  diary: string | null;
  peopleUpdated: number;
  faded: number;
}

export async function consolidate(now = new Date()): Promise<SleepReport> {
  // 1. diary — distil the day's notable moments
  const events = await recentEvents(50);
  const highlights = events
    .filter((e) => e.decide.intent === "arriving" || e.voice)
    .map((e) => e.voice?.text || e.act.storyTemplate)
    .slice(-12);
  const diaryText = await summarizeDay(highlights);
  if (diaryText) {
    await db.insert(diary).values({ day: now.toISOString().slice(0, 10), text: diaryText });
  }

  // 2. refresh summaries for recently-active viewers
  const since = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const people = await activePeopleSince(since);
  let peopleUpdated = 0;
  for (const p of people) {
    const msgs = await chatMessagesOf(p.sessionId, 8);
    const summary = await summarizePerson(p.handle, msgs);
    if (summary) {
      await setSummary(p.sessionId, summary);
      peopleUpdated += 1;
    }
  }

  // 3. decay bonds for the quiet ones
  const faded = await decayBonds(now);

  return { diary: diaryText, peopleUpdated, faded };
}
