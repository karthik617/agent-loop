import { currentState, recentEvents, eventsSince } from "@/lib/brain/store";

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
  let closed = false;

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (closed) return;
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      const [state, events] = await Promise.all([currentState(), recentEvents(30)]);
      cursor = events.at(-1)?.seq ?? 0;
      send("snapshot", { state, events });

      const tick = async () => {
        if (closed) return;
        try {
          const fresh = await eventsSince(cursor);
          if (fresh.length) {
            cursor = fresh.at(-1)!.seq;
            const state = await currentState();
            send("update", { state, events: fresh });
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
