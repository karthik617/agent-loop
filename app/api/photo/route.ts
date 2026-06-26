import { NextResponse } from "next/server";
import { getPlacePhoto } from "@/lib/perceive/photo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A real photo of the given city (cached; fetched from Wikipedia on a miss). */
export async function GET(req: Request) {
  const city = new URL(req.url).searchParams.get("city")?.trim();
  if (!city) return NextResponse.json({ photo: null });
  const photo = await getPlacePhoto(city);
  return NextResponse.json({ photo });
}
