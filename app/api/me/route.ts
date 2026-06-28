import { NextResponse } from "next/server";
import { currentSession } from "@/lib/identity";
import { getPerson } from "@/lib/people/people";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The current viewer's profile, so the dashboard can greet a returning friend. */
export async function GET() {
  const sid = await currentSession();
  const person = sid ? await getPerson(sid) : null;
  return NextResponse.json({
    person: person
      ? {
          handle: person.handle,
          bond: person.bond,
          summary: person.summary,
          deeds: person.deeds,
          follows: person.followsBotId,
          nickname: person.nickname,
        }
      : null,
  });
}
