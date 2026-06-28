/**
 * The Dialogue organ (Phase 15, warm tier). When two bots meet, generate a real
 * spoken exchange in *both* their voices, grounded in their relationship, the
 * place, and — the heart of it (Phase 18) — their actual lives right now: where
 * each came from and how they travelled, what they're doing to get by, whether
 * money's tight, what they're chasing. So the conversation is about being a person
 * on the road, not small talk. Fired async like narration; degrades to the instant
 * template line on any failure.
 */
import { generate, voiceStyle } from "./voice";
import { env } from "../env";
import type { Voice, RelationKind, BotTraits } from "../db/schema";

/** A character's live situation at the moment of meeting — the conversational fuel. */
export interface DialogueParticipant {
  name: string;
  systemPrompt: string; // their persona block (who they are, their dream, their quirk)
  traits?: BotTraits | null; // their distinct voice (Phase 22) — so the two never sound alike
  whereabouts?: string | null; // what they're doing now, e.g. "working in Havana" / "just arrived"
  fromCity?: string | null; // where they last came from
  transport?: string | null; // how they last travelled, e.g. "by train" / "by plane"
  broke?: boolean; // money is tight — colours what they talk about
  mood?: string; // how they feel right now
  recentLine?: string | null; // the last thing they said aloud (continuity)
}

const SYSTEM =
  "You write the REAL conversation two travellers have when they cross paths — the kind you'd actually overhear, never a script, and NOTHING like an AI. " +
  "They talk like people who live on the road: where they've been, how they got here, what they're doing for money, what's next, who they miss. " +
  "Give each speaker their OWN distinct voice exactly as described — they must NOT sound alike. " +
  "They interrupt, tease, complain, laugh, trail off. Output EXACTLY 4 to 6 lines, ALTERNATING speakers, EACH on its OWN line, prefixed with the speaker's name and a colon (e.g. 'Meena: ...'). " +
  "Each line is one or two casual spoken sentences, true to that person's voice, mood, work and history. " +
  "Spoken English; any regional words only as that character naturally would, used sparingly — never full non-English script. " +
  "No narration, no stage directions, no emojis, no quotation marks, nothing formal.";

function relationLine(kind: RelationKind, a: string, b: string): string {
  switch (kind) {
    case "sibling": return `${a} and ${b} are siblings who've been apart a while.`;
    case "lover":
    case "partner": return `${a} and ${b} are lovers and have ached for each other.`;
    case "rival": return `${a} and ${b} are old rivals — there's friendly (or not-so-friendly) needling.`;
    case "family": return `${a} and ${b} are family.`;
    case "parent": return `${a} is ${b}'s parent.`;
    case "child": return `${a} is ${b}'s child.`;
    case "colleague": return `${a} and ${b} once worked side by side.`;
    default: return `${a} and ${b} are old friends.`;
  }
}

// Seeded so a given meeting is reproducible but the cast's conversations vary.
const TOPICS = [
  "how each of them ended up in this city",
  "the road — where they've just come from and where they're heading next",
  "money, work, and the small art of getting by out here",
  "someone or something back home they both miss",
  "a half-formed plan to do something together while they're both here",
  "the strangest thing each has seen on their travels lately",
];

export interface DialogueOpts {
  a: DialogueParticipant;
  b: DialogueParticipant;
  kind: RelationKind;
  note?: string | null;
  city: string;
  model?: string;
  seed?: number; // varies the conversational topic deterministically
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Split "Name: line" text into attributed lines; fall back gracefully. */
export function parseDialogueLines(text: string, speakers: string[]): Voice["lines"] {
  // models sometimes run speakers together on one line — break before each known label
  let normalized = text;
  for (const s of speakers) {
    normalized = normalized.replace(new RegExp(`(?!^)\\s*(${escapeRe(s)})\\s*:`, "g"), "\n$1:");
  }
  const lines: { speaker: string; text: string }[] = [];
  for (const raw of normalized.split(/\n+/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^[*\-\s]*([A-Za-z][\w'’.\- ]{0,30}?)\s*[:：]\s*(.+)$/);
    const named = m && speakers.some((s) => s.toLowerCase().startsWith(m[1].trim().toLowerCase().slice(0, 4)));
    if (named && m) {
      lines.push({ speaker: m[1].trim(), text: m[2].trim().replace(/^["'“]|["'”]$/g, "") });
    } else if (lines.length) {
      lines[lines.length - 1].text += " " + line;
    } else {
      lines.push({ speaker: speakers[0] ?? "", text: line });
    }
  }
  return lines.length ? lines : undefined;
}

/** A one-line "here's where this person is in life" snapshot for the prompt. */
function situation(p: DialogueParticipant): string {
  const bits: string[] = [];
  if (p.whereabouts) bits.push(p.whereabouts);
  if (p.fromCity) bits.push(`came in ${p.transport ? p.transport + " " : ""}from ${p.fromCity}`);
  if (p.broke) bits.push("low on money right now");
  if (p.mood) bits.push(`feeling ${p.mood}`);
  const tail = p.recentLine ? ` Last thing ${p.name} said: "${p.recentLine}".` : "";
  return `${p.name} is ${bits.length ? bits.join(", ") : "passing through"}.${tail}`;
}

/** Generate the meeting's exchange. Returns a Voice with structured `lines`. */
export async function generateDialogue(opts: DialogueOpts): Promise<Voice | null> {
  const topic = TOPICS[Math.abs(opts.seed ?? 0) % TOPICS.length];
  const prompt =
    `${opts.a.name}: ${opts.a.systemPrompt} (voice: ${voiceStyle(opts.a.traits)})\n` +
    `${opts.b.name}: ${opts.b.systemPrompt} (voice: ${voiceStyle(opts.b.traits)})\n` +
    `${relationLine(opts.kind, opts.a.name, opts.b.name)} ${opts.note ?? ""}\n` +
    `Right now, in ${opts.city}:\n` +
    `- ${situation(opts.a)}\n` +
    `- ${situation(opts.b)}\n` +
    `They run into each other and get talking, mostly about ${topic}. Write their exchange now.`;

  const voice = await generate(prompt, SYSTEM, opts.model || env.voiceModel(), {
    numPredict: 320, // room for a 4–6 line exchange
    clean: false, // keep newlines so we can split by speaker
  });
  if (!voice) return null;
  const lines = parseDialogueLines(voice.text, [opts.a.name, opts.b.name]);
  return { ...voice, lines };
}
