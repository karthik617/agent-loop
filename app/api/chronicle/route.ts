import { NextResponse } from "next/server";
import { buildChronicle } from "@/lib/chronicle";
import { DEFAULT_BOT } from "@/lib/brain/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A character's chronicle (Phase 24) — the shareable saga, read-only. */
export async function GET(req: Request) {
  const botId = new URL(req.url).searchParams.get("bot") ?? DEFAULT_BOT;
  return NextResponse.json(await buildChronicle(botId));
}
