/**
 * A real photo of where Elango is — fetched from Wikipedia (keyless) and cached
 * in Postgres. This is what makes the Eyes organ honest: it looks at an actual
 * image of the place, not a scene we drew ourselves. Failure degrades to null.
 *
 *   PHOTO_OFFLINE=1   skip the network (tests/offline) → null
 */
import { eq } from "drizzle-orm";
import { db } from "../db";
import { placePhoto, type PlacePhotoRow } from "../db/schema";

const UA = "Elango/1.0 (educational livestream character; contact: local)";

export interface PlacePhoto {
  city: string;
  url: string; // image (thumbnail) URL
  credit: string;
  pageUrl: string | null;
}

function toPhoto(row: PlacePhotoRow): PlacePhoto {
  return { city: row.city, url: row.url, credit: row.credit, pageUrl: row.pageUrl };
}

export interface WikiSummary {
  title?: string;
  thumbnail?: { source?: string };
  originalimage?: { source?: string };
  content_urls?: { desktop?: { page?: string } };
}

/** Pure: pull the photo fields out of a Wikipedia summary response. */
export function parseSummary(j: WikiSummary, city: string): Omit<PlacePhoto, "city"> | null {
  const img = j.thumbnail?.source ?? j.originalimage?.source;
  if (!img) return null;
  return {
    url: img,
    credit: `${j.title ?? city} · via Wikipedia`,
    pageUrl: j.content_urls?.desktop?.page ?? null,
  };
}

async function fetchFromWikipedia(city: string): Promise<Omit<PlacePhoto, "city"> | null> {
  const title = encodeURIComponent(city);
  const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${title}`;
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    return parseSummary((await res.json()) as WikiSummary, city);
  } catch {
    return null;
  }
}

/** Cached real photo for a city: cache → Wikipedia → null. */
export async function getPlacePhoto(city: string): Promise<PlacePhoto | null> {
  const cached = await db.select().from(placePhoto).where(eq(placePhoto.city, city)).limit(1);
  if (cached.length) return toPhoto(cached[0]);
  if (process.env.PHOTO_OFFLINE === "1") return null;

  const found = await fetchFromWikipedia(city);
  if (!found) return null; // don't cache misses — a transient failure shouldn't stick

  await db
    .insert(placePhoto)
    .values({ city, url: found.url, credit: found.credit, pageUrl: found.pageUrl, source: "wikipedia" })
    .onConflictDoNothing();
  return { city, ...found };
}

/** Download an image and base64-encode it — for handing a real photo to the VLM. */
export async function fetchImageBase64(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.toString("base64");
  } catch {
    return null;
  }
}
