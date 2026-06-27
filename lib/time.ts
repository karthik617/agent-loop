/**
 * Real Indian Standard Time. Elango lives in Tamil Nadu, so his clock, his
 * day/night (when he walks vs rests), his sky and the dashboard theme all follow
 * actual IST — not a fictional accelerated clock.
 */
const TZ = "Asia/Kolkata";
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * A Date whose local fields (getHours/getDate/…) read as the IST wall clock,
 * regardless of the server's timezone. Used as `now` everywhere in the loop.
 */
export function istWallClock(d: Date = new Date()): Date {
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const v = (t: string) => Number(p.find((x) => x.type === t)?.value);
  const hour = v("hour") % 24; // some locales render midnight as 24
  return new Date(v("year"), v("month") - 1, v("day"), hour, v("minute"), v("second"));
}

/** "Fri 27 Jun · 14:30 IST" from an IST wall-clock Date. */
export function istLabel(now: Date): string {
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  return `${DOW[now.getDay()]} ${now.getDate()} ${MON[now.getMonth()]} · ${hh}:${mm} IST`;
}
