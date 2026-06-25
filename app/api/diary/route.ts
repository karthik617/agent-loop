import { NextResponse } from "next/server";
import { desc } from "drizzle-orm";
import { db } from "@/lib/db";
import { diary } from "@/lib/db/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Recent diary entries — the shareable recap from the sleep pass. */
export async function GET() {
  const entries = await db.select().from(diary).orderBy(desc(diary.id)).limit(7);
  return NextResponse.json({ entries });
}
