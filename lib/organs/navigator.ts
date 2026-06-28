/**
 * The Navigator (Phase 17) — the reasoning brain that makes a character's
 * human-like life decisions. When a bot finishes a stay it enters DECIDING; the
 * worker calls this organ (warm tier, off the hot path) and the result is carried
 * back as `world_state.pendingDecision`, which the deterministic hot path applies.
 *
 * Uses a stronger small reasoner (qwen3:4b) with Ollama structured outputs: a JSON
 * schema constrains the response, temperature 0 maximises adherence, and thinking
 * is off by default (CPU is slow). The model only *chooses*; the hot path enforces
 * the money/transport. Any failure → a deterministic fallback so the world never
 * stalls (mirrors how every other organ degrades to a template).
 */
import { ollama } from "../ollama";
import { withOllama } from "../ollama-gate";
import { env } from "../env";
import type { PendingDecision, TransportKey } from "../db/schema";
import { cityByName } from "../journey/route";
import { haversineKm } from "../journey/geo";
import {
  availableModes,
  cheapestAffordable,
  legCostFor,
  costHint,
  TRANSIT_KM,
  type TransportMode,
} from "../journey/transport";
import { chooseNextDestination } from "../journey/destinations";
import { WORK_THRESHOLD } from "../economy/profiles";

const TIMEOUT_MS = Number(process.env.DECIDE_TIMEOUT_MS ?? 120000);
const ACTIONS = ["stay", "travel", "rest", "work"] as const;

/** What the navigator knows about the bot when it decides. */
export interface NavigatorInput {
  persona: { name: string; systemPrompt: string; interjection?: string };
  fromCity: string; // origin for any travel leg (the current city)
  city: string; // where they are now
  wallet: number;
  energy: number;
  mood: string;
  dailyCost: number;
  visited: string[];
  candidateCities: string[]; // nearby options the worker offered (already novelty-filtered)
  affinityByCity: Record<string, { affinity: number; visitCount: number; memory?: string | null }>;
  pulls: { name: string; city: string; kind: string; bond: number }[]; // relationships worth weighing
  votedTarget?: string | null;
  questTarget?: string | null;
  nowTick: number; // the bot's tickCount when the decision was requested (staleness stamp)
}

interface CandidateView {
  city: string;
  note: string;
  km: number;
  novel: boolean;
  affinity: number | null;
  memory: string | null;
  modes: { key: TransportKey; label: string; costHint: string; comfort: number; affordable: boolean }[];
}

/** The JSON schema Ollama constrains the model to (structured outputs). targetCity +
 *  transport are required so the constrained decoder actually fills them on a travel
 *  choice (they're ignored by code for stay/rest/work). */
const SCHEMA = {
  type: "object",
  properties: {
    action: { type: "string", enum: [...ACTIONS] },
    targetCity: { type: "string" },
    transport: { type: "string", enum: ["walk", "bus", "train", "flight", "boat"] },
    reason: { type: "string" },
  },
  required: ["action", "targetCity", "transport", "reason"],
} as const;

/** Make a human-like decision. Always resolves to a usable decision (never null). */
export async function navigate(input: NavigatorInput): Promise<PendingDecision> {
  if (process.env.NAVIGATOR_OFFLINE === "1") return fallbackDecision(input);

  const candidates = input.candidateCities.map((c) => detailFor(input.fromCity, c, input.wallet, input.affinityByCity));
  const system = systemPrompt(input.persona);
  const prompt = renderPrompt(input, candidates);

  // think:false is required: with the JSON schema, qwen3's thinking mode returns an
  // empty answer (its reasoning lands in a separate channel). Disabling it gives clean,
  // fast, schema-valid JSON. Slow on CPU (~10s) but that's acceptable here.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await withOllama(() =>
        withTimeout(
          ollama.generate({
            model: env.decisionModel(),
            system: attempt === 0 ? system : `${system} Return ONLY the JSON object, nothing else.`,
            prompt,
            format: SCHEMA,
            think: false,
            options: { temperature: 0, num_predict: 256 },
          }),
          TIMEOUT_MS,
        ),
      );
      const parsed = parseJson(res.response);
      const decision = parsed && validate(parsed, input, candidates);
      if (decision) return { ...decision, decidedAtTick: input.nowTick, model: env.decisionModel() };
    } catch {
      // timeout / Ollama down / bad JSON → try once more, then fall back
    }
  }
  return fallbackDecision(input);
}

function systemPrompt(persona: NavigatorInput["persona"]): string {
  return (
    `${persona.systemPrompt}\n` +
    `You are a real person choosing what to do next on the road — not an AI. Weigh your money, your energy, ` +
    `your mood, the people you care about, comfort, and your taste for somewhere NEW versus a place you truly loved. ` +
    `A real traveller only returns to a place they adored; otherwise they want somewhere fresh. If money is tight you ` +
    `stay and work before travelling on, and you pick transport the way a real person would (cheap bus when broke, a ` +
    `comfortable train or a splurge flight when it's worth it). Decide for yourself.`
  );
}

function renderPrompt(input: NavigatorInput, candidates: CandidateView[]): string {
  const cands = candidates
    .map((c, i) => {
      const modes = c.modes
        .map((m) => `${m.label} (${m.costHint}, comfort ${Math.round(m.comfort * 100)}%${m.affordable ? "" : ", too pricey"})`)
        .join("; ");
      const fam = c.novel
        ? "you've never been"
        : `you've been before — ${c.affinity != null && c.affinity >= 0.7 ? "and loved it" : "but felt lukewarm"}${c.memory ? ` (${c.memory})` : ""}`;
      return `${i + 1}. ${c.city} — ${c.km} km away, ${c.note}. (${fam}.) Ways there: ${modes || "none nearby"}.`;
    })
    .join("\n");
  const pulls = input.pulls.length
    ? input.pulls.map((p) => `${p.name} (your ${p.kind}, in ${p.city})`).join("; ")
    : "no one close is calling right now";
  const quest = input.questTarget ? ` Something is drawing you toward ${input.questTarget}.` : "";
  return (
    `You're in ${input.city}. Wallet: ${Math.round(input.wallet)} coins (living costs about ${Math.round(input.dailyCost)}/day). ` +
    `Energy: ${Math.round(input.energy)}/100. You feel ${input.mood}.${quest}\n` +
    `People you care about: ${pulls}.\n` +
    `Places you could head to next:\n${cands}\n\n` +
    `Choose ONE: "stay" (linger here longer), "rest", "work" (earn money), or "travel" to one of the places above. ` +
    `If you travel, set targetCity to its exact name and transport to how you'd go. Give a short, human reason.`
  );
}

function detailFor(
  fromCity: string,
  city: string,
  wallet: number,
  affinity: NavigatorInput["affinityByCity"],
): CandidateView {
  const a = cityByName(fromCity);
  const b = cityByName(city);
  const km = a && b ? Math.round(haversineKm(a, b)) : 0;
  const source = km > TRANSIT_KM ? "straight" : "osrm";
  const modes = availableModes(km, source).map((m) => ({
    key: m.key,
    label: m.label,
    costHint: costHint(km, m),
    comfort: m.comfort,
    affordable: legCostFor(m, km) <= wallet,
  }));
  const af = affinity[city];
  return {
    city,
    note: cityByName(city)?.note ?? "",
    km,
    modes,
    novel: !af || af.visitCount === 0,
    affinity: af ? af.affinity : null,
    memory: af?.memory ?? null,
  };
}

interface ParsedDecision {
  action?: string;
  targetCity?: string;
  transport?: string;
  reason?: string;
}

function parseJson(raw: string | undefined): ParsedDecision | null {
  if (!raw) return null;
  // tolerate a stray <think> block or prose around the JSON
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1)) as ParsedDecision;
  } catch {
    return null;
  }
}

function validate(
  p: ParsedDecision,
  input: NavigatorInput,
  candidates: CandidateView[],
): Omit<PendingDecision, "decidedAtTick" | "model"> | null {
  const action = p.action as PendingDecision["action"];
  if (!ACTIONS.includes(action)) return null;
  const reason = clip(p.reason) || "Following my gut.";

  if (action !== "travel") return { action, reason };

  // travel: the target must be a real, different city — prefer one we actually offered
  let target = p.targetCity && cityByName(p.targetCity) ? p.targetCity : null;
  if (!target || !candidates.some((c) => c.city === target)) target = candidates[0]?.city ?? null;
  if (!target || target === input.city) return null;

  const mode = affordableModeFor(input.fromCity, target, input.wallet, p.transport as TransportKey | undefined);
  return { action: "travel", targetCity: target, transport: mode.key, reason };
}

/** Honour the chosen mode if it's available + affordable; otherwise the cheapest affordable. */
function affordableModeFor(
  fromCity: string,
  toCity: string,
  wallet: number,
  preferred?: TransportKey,
): TransportMode {
  const a = cityByName(fromCity);
  const b = cityByName(toCity);
  const km = a && b ? haversineKm(a, b) : 0;
  const source = km > TRANSIT_KM ? "straight" : "osrm";
  if (preferred) {
    const m = availableModes(km, source).find((x) => x.key === preferred);
    if (m && legCostFor(m, km) <= wallet) return m;
  }
  return cheapestAffordable(km, source, wallet);
}

/** Deterministic choice — broke → work, else proximity/novelty target + cheapest affordable mode. */
function fallbackDecision(input: NavigatorInput): PendingDecision {
  const base = { decidedAtTick: input.nowTick, model: "fallback" };
  if (input.wallet < WORK_THRESHOLD) {
    return { action: "work", reason: "Funds are low — best to earn a little before moving on.", ...base };
  }
  const target = chooseNextDestination(input.fromCity, {
    votedTarget: input.votedTarget,
    questTarget: input.questTarget,
    visited: input.visited,
    seed: input.nowTick,
    affinityByCity: input.affinityByCity,
  });
  if (!target || target === input.city) {
    return { action: "stay", reason: "Nowhere new is calling yet — I'll linger a little longer.", ...base };
  }
  const mode = affordableModeFor(input.fromCity, target, input.wallet);
  return { action: "travel", targetCity: target, transport: mode.key, reason: `Time to head for ${target}.`, ...base };
}

function clip(s: string | undefined): string {
  return (s ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error("navigator timeout")), ms))]);
}
