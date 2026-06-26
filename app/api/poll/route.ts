import { NextResponse } from "next/server";
import { currentState, tally } from "@/lib/brain/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The open "where next?" poll: pitched candidates merged with live vote tallies. */
export async function GET() {
  const state = await currentState();
  const poll = state?.poll ?? null;
  if (!poll) return NextResponse.json({ poll: null });

  const votes = await tally(poll.forCity);
  const voteOf = (city: string) => votes.find((v) => v.city === city)?.votes ?? 0;
  return NextResponse.json({
    poll: {
      forCity: poll.forCity,
      candidates: poll.candidates.map((c) => ({ ...c, votes: voteOf(c.city) })),
    },
  });
}
