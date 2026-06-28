import { NextResponse } from "next/server";
import { currentState, allStates, recentEvents, DEFAULT_BOT } from "@/lib/brain/store";
import { listBots, listRelationships, getWorldClock, listActiveScenarios } from "@/lib/world/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The whole world: every bot's state + the cast registry + relationships + the
 *  merged event feed + the director's mood. `state`/`events` are kept (single-bot
 *  shape) for E2E + the legacy view; the rest power the cast view. */
export async function GET(req: Request) {
  const botId = new URL(req.url).searchParams.get("bot") ?? DEFAULT_BOT;
  const [state, states, bots, relationships, events, clock, scenarios] = await Promise.all([
    currentState(botId),
    allStates(),
    listBots(),
    listRelationships(),
    recentEvents(80),
    getWorldClock(),
    listActiveScenarios(),
  ]);
  return NextResponse.json({
    state,
    states,
    bots,
    relationships,
    events,
    director: { mood: clock.mood, worldTick: clock.worldTick },
    scenarios: scenarios.map((s) => ({
      key: s.key,
      kind: s.kind,
      participants: s.participants,
      targetCity: s.targetCity,
      title: s.payload?.title ?? "",
    })),
  });
}
