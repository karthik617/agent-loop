import {
  currentState,
  allStates,
  recentEvents,
  eventsSince,
  amendmentsSince,
  latestAmendmentAt,
} from "@/lib/brain/store";
import { listBots, listRelationships, getWorldClock, listActiveScenarios } from "@/lib/world/store";

type ScenarioRow = Awaited<ReturnType<typeof listActiveScenarios>>[number];
const trimScenarios = (rows: ScenarioRow[]) =>
  rows.map((s) => ({ key: s.key, kind: s.kind, participants: s.participants, targetCity: s.targetCity, title: s.payload?.title ?? "" }));

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Server-Sent Events: pushes the live world. Emits an initial snapshot, then
 * polls for new tick events (and refreshed state) once a second. Polling keeps
 * Phase 1 simple and robust; LISTEN/NOTIFY can replace it later if needed.
 */
export async function GET(req: Request) {
  const encoder = new TextEncoder();
  let cursor = 0;
  let amendCursor = new Date(0);
  let closed = false;

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (closed) return;
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      const [state, states, bots, relationships, events, clock, scenarios, lastAmend] = await Promise.all([
        currentState(),
        allStates(),
        listBots(),
        listRelationships(),
        recentEvents(80),
        getWorldClock(),
        listActiveScenarios(),
        latestAmendmentAt(),
      ]);
      cursor = events.at(-1)?.seq ?? 0;
      amendCursor = lastAmend ?? new Date(0);
      send("snapshot", { state, states, bots, relationships, events, director: { mood: clock.mood }, scenarios: trimScenarios(scenarios) });

      const tick = async () => {
        if (closed) return;
        try {
          const [fresh, amended] = await Promise.all([
            eventsSince(cursor),
            amendmentsSince(amendCursor),
          ]);
          if (fresh.length) cursor = fresh.at(-1)!.seq;
          if (amended.length) amendCursor = amended.at(-1)!.amendedAt ?? amendCursor;

          if (fresh.length || amended.length) {
            const [state, states, clock, scenarios] = await Promise.all([
              currentState(),
              allStates(),
              getWorldClock(),
              listActiveScenarios(),
            ]);
            // amendments re-send full rows so the client merges late organ results by seq
            send("update", { state, states, events: fresh, amendments: amended, director: { mood: clock.mood }, scenarios: trimScenarios(scenarios) });
          } else {
            send("heartbeat", { t: cursor });
          }
        } catch {
          // transient DB hiccup — keep the stream alive, retry next interval
        }
      };

      const interval = setInterval(tick, 1000);
      req.signal.addEventListener("abort", () => {
        closed = true;
        clearInterval(interval);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
