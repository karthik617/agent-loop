import { NextResponse } from "next/server";
import { currentState, recentEvents } from "@/lib/brain/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Current world state + the recent event feed. Polled by the UI and E2E. */
export async function GET() {
  const [state, events] = await Promise.all([currentState(), recentEvents(30)]);
  return NextResponse.json({ state, events });
}
