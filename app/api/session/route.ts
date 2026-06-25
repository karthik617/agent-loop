import { NextResponse } from "next/server";
import { ensureSession } from "@/lib/identity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Ensure the viewer has a durable session cookie; the UI calls this on load. */
export async function GET() {
  const sessionId = await ensureSession();
  return NextResponse.json({ sessionId });
}
