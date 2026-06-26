import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { legGeometry } from "@/lib/db/schema";
import { CITIES } from "@/lib/journey/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Map data: the city pool + every road leg geometry travelled so far (as [lat,lon]). */
export async function GET() {
  const rows = await db.select().from(legGeometry);
  return NextResponse.json({
    cities: CITIES.map((c) => ({ name: c.name, lat: c.lat, lon: c.lon })),
    legs: rows.map((r) => ({
      from: r.fromCity,
      to: r.toCity,
      source: r.source,
      points: r.polyline.map(([lon, lat]) => [lat, lon] as [number, number]),
    })),
  });
}
