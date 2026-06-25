/**
 * Anonymous, durable identity. No accounts — a long-lived httpOnly cookie holds
 * a random session id that anchors a viewer across visits (spec 02). The handle
 * is just a display name carried per message; Phase 6 folds it into a profile.
 */
import { cookies } from "next/headers";

const COOKIE = "elango_sid";
const YEAR = 60 * 60 * 24 * 365;

export async function ensureSession(): Promise<string> {
  const jar = await cookies();
  let sid = jar.get(COOKIE)?.value;
  if (!sid) {
    sid = crypto.randomUUID();
    jar.set(COOKIE, sid, { httpOnly: true, sameSite: "lax", maxAge: YEAR, path: "/" });
  }
  return sid;
}

export async function currentSession(): Promise<string | null> {
  const jar = await cookies();
  return jar.get(COOKIE)?.value ?? null;
}

/** Keep handles short and printable: letters/digits/space/dot/dash only. */
export function sanitizeHandle(raw: unknown): string {
  const s = typeof raw === "string" ? raw.replace(/[^\w .-]/g, "").trim().slice(0, 24) : "";
  return s || "machan";
}
