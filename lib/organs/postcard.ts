/**
 * Hands organ (cold tier) — a postcard from wherever Elango is. On a GPU box this
 * would be a diffusion image; on CPU we render a deterministic, self-contained SVG
 * (sky tinted by the time of day, a landmark silhouette, the city + weather). It's
 * instant, so it attaches inline rather than streaming late.
 */
import type { Hands } from "../db/schema";
import { encodePng } from "./png";

export interface PostcardCtx {
  city: string;
  partOfDay: string;
  weather: string | null;
  tempC: number | null;
  totalKm: number;
  mood: string;
}

const SKY: Record<string, [string, string]> = {
  dawn: ["#f6a37b", "#fce8c8"],
  morning: ["#7ec8e3", "#d7f0fb"],
  afternoon: ["#4a90d9", "#bfe0f5"],
  evening: ["#ef6f53", "#f7c98b"],
  night: ["#0b1026", "#22314f"],
};

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function renderPostcard(ctx: PostcardCtx): Hands {
  const [top, bottom] = SKY[ctx.partOfDay] ?? SKY.afternoon;
  const night = ctx.partOfDay === "night";
  const orb = night
    ? `<circle cx="320" cy="70" r="26" fill="#f4f1de"/><circle cx="312" cy="64" r="22" fill="${bottom}"/>`
    : `<circle cx="320" cy="74" r="30" fill="#ffe79a"/>`;
  const stars = night
    ? Array.from({ length: 18 }, (_, i) => `<circle cx="${(i * 53) % 380 + 10}" cy="${(i * 31) % 120 + 12}" r="1.4" fill="#fff" opacity="0.8"/>`).join("")
    : "";

  const weather = ctx.weather ? `${ctx.weather}${ctx.tempC != null ? `, ${Math.round(ctx.tempC)}°C` : ""}` : "clear";
  const caption = `${ctx.city}, ${ctx.partOfDay} — ${weather}`;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="260" viewBox="0 0 400 260">
<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
<stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient></defs>
<rect width="400" height="260" fill="url(#sky)"/>
${stars}${orb}
<path d="M0 200 L70 150 L110 200 Z" fill="#2f5d3a" opacity="0.85"/>
<path d="M90 200 L150 130 L210 200 Z" fill="#27492f" opacity="0.9"/>
<rect x="250" y="150" width="40" height="50" fill="#6b4f2a"/>
<polygon points="250,150 270,120 290,150" fill="#8a6a3a"/>
<rect x="0" y="200" width="400" height="60" fill="#3b4a2f"/>
<rect x="0" y="218" width="400" height="42" fill="#2c3a24"/>
<text x="20" y="238" font-family="Georgia, serif" font-size="22" fill="#fff" font-weight="bold">${esc(ctx.city)}</text>
<text x="20" y="254" font-family="Georgia, serif" font-size="11" fill="#e7ecea">${esc(weather)} · ${Math.round(ctx.totalKm)} km</text>
<text x="380" y="238" text-anchor="end" font-family="Georgia, serif" font-size="11" fill="#e7ecea" opacity="0.85">Elango · ${esc(ctx.mood)}</text>
</svg>`;

  const dataUri = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  return { dataUri, caption };
}

function hex(c: string): [number, number, number] {
  const n = parseInt(c.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * A raster scene PNG of where Elango is — a real image for the Eyes VLM to read.
 * Sky gradient by time of day, ground, and a sun/moon. Pure Node, no deps.
 */
export function renderScenePng(ctx: PostcardCtx, w = 256, h = 160): Buffer {
  const [top, bottom] = SKY[ctx.partOfDay] ?? SKY.afternoon;
  const [tr, tg, tb] = hex(top);
  const [br, bg, bb] = hex(bottom);
  const night = ctx.partOfDay === "night";
  const horizon = Math.floor(h * 0.7);
  const orbX = w * 0.78;
  const orbY = h * 0.28;
  const orbR = night ? 14 : 18;
  const [or_, og, ob] = night ? [244, 241, 222] : [255, 231, 154];

  return encodePng(w, h, (x, y) => {
    if (y >= horizon) return [44, 58, 36]; // ground
    const dx = x - orbX;
    const dy = y - orbY;
    if (dx * dx + dy * dy <= orbR * orbR) return [or_, og, ob]; // sun/moon
    const t = y / horizon; // sky gradient
    return [
      Math.round(tr + (br - tr) * t),
      Math.round(tg + (bg - tg) * t),
      Math.round(tb + (bb - tb) * t),
    ];
  });
}
