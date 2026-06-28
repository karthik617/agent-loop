/**
 * The Correspondence organ (Phase 16, warm tier). Bots scattered across the world
 * stay in touch — when two related bots are far apart, one shares a small moment
 * from the road via some medium (a letter, a call, a postcard, a text). Generated
 * async like narration; degrades to the instant template line on any failure.
 */
import { generate, voiceStyle } from "./voice";
import { env } from "../env";
import type { Voice, RelationKind, BotTraits } from "../db/schema";

export const MEDIUMS = ["a letter", "a phone call", "a postcard", "a text message", "a voice note"];

const SYSTEM =
  "Write a short, real personal message from one traveller to a faraway friend or loved one — the way an actual person texts or writes, NOT an AI. " +
  "Warm, casual, a little messy, full of feeling, in the sender's OWN distinct voice as described. " +
  "1 to 3 sentences, first person, spoken English with any regional words used sparingly, only as that person naturally would. " +
  "Share one small vivid moment from the road and ask after them. No greeting header, no signature, no quotation marks, no emojis, nothing formal.";

function relationLine(kind: RelationKind, to: string): string {
  switch (kind) {
    case "lover":
    case "partner": return `${to} is your love, far away.`;
    case "sibling": return `${to} is your sibling.`;
    case "family": return `${to} is family.`;
    case "rival": return `${to} is your rival — keep it barbed but familiar.`;
    default: return `${to} is your friend.`;
  }
}

export interface CorrespondOpts {
  from: { name: string; systemPrompt: string; traits?: BotTraits | null };
  toName: string;
  kind: RelationKind;
  fromCity: string;
  medium: string;
  model?: string;
}

/** Generate the body of a remote message. */
export async function generateCorrespondence(opts: CorrespondOpts): Promise<Voice | null> {
  const prompt =
    `${opts.from.systemPrompt}\nYour voice: ${voiceStyle(opts.from.traits)}.\n` +
    `You are in ${opts.fromCity}, far from ${opts.toName}. ${relationLine(opts.kind, opts.toName)} ` +
    `Write ${opts.medium} to ${opts.toName} now — a small moment from ${opts.fromCity}, and ask how they are.`;
  return generate(prompt, SYSTEM, opts.model || env.voiceModel(), { numPredict: 120 });
}
