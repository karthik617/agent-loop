"use client";

import { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { themeFor } from "@/lib/theme";

// Leaflet touches `window`, so load the map client-side only.
const ElangoMap = dynamic(() => import("./ElangoMap"), {
  ssr: false,
  loading: () => <div className="h-full w-full animate-pulse bg-surface-container" />,
});

type State = {
  city: string;
  mood: string;
  energy: number;
  wallet: number;
  totalKm: number;
  tickCount: number;
  lat: number;
  lon: number;
  quest: { text: string; targetCity: string; deadlineTick: number } | null;
  needsHelp: boolean;
  peril: string | null;
};

type Event = {
  seq: number;
  ts: string;
  kind: string;
  perceive: {
    city: string;
    partOfDay: string;
    lat: number;
    lon: number;
    weather: string | null;
    tempC: number | null;
    moon: string;
    clock?: string;
    memory?: string[];
    chat?: { handle: string; message: string; sessionId: string };
  };
  decide: { mood: string; intent: string; route: string[] };
  act: {
    storyTemplate: string;
    energy: number;
    movedKm: number;
    speedKmh?: number;
    traffic?: string;
    etaMin?: number | null;
  };
  voice: { text: string; model: string; ms: number; source?: string } | null;
  world: { beat: string; text: string; score: number } | null;
  hands: { dataUri: string; caption: string } | null;
  eyes: { observation: string; model: string } | null;
};

/** Small wrapper around the Material Symbols icon font. */
function Icon({ name, className = "" }: { name: string; className?: string }) {
  return (
    <span aria-hidden className={`material-symbols-outlined ${className}`}>
      {name}
    </span>
  );
}

// Beat chips: tinted bg + mid-tone (600) text so they read on both light and
// dark glass surfaces.
const BEAT_STYLE: Record<string, string> = {
  reaction: "bg-rose-500/15 border-rose-500/40 text-rose-600",
  mood: "bg-amber-500/15 border-amber-500/40 text-amber-600",
  detour: "bg-primary/15 border-primary/40 text-primary",
  quest: "bg-violet-500/15 border-violet-500/40 text-violet-600",
  stakes: "bg-red-500/20 border-red-500/50 text-red-600",
};

/** The line we show: the LLM voice once it lands, the instant template until then. */
function lineOf(e: Event): string {
  return e.voice?.text || e.act.storyTemplate;
}

// Sentiment icons (Material Symbols) keyed by mood.
const MOOD_ICON: Record<string, string> = {
  content: "sentiment_satisfied",
  delighted: "sentiment_very_satisfied",
  weary: "sentiment_stressed",
  sleepy: "bedtime",
};

export default function Home() {
  const [state, setState] = useState<State | null>(null);
  const [events, setEvents] = useState<Event[]>([]);
  const [connected, setConnected] = useState(false);
  const [handle, setHandle] = useState<string>(() =>
    typeof window !== "undefined" ? localStorage.getItem("elango_handle") || "" : "",
  );
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);

  const [me, setMe] = useState<{ handle: string; bond: string; summary: string } | null>(null);
  const [diary, setDiary] = useState<{ id: number; day: string; text: string }[]>([]);
  const [poll, setPoll] = useState<{
    forCity: string;
    candidates: { city: string; pitch: string; votes: number; source?: string }[];
  } | null>(null);

  const loadPoll = () =>
    fetch("/api/poll")
      .then((r) => r.json())
      .then((d) => setPoll(d.poll))
      .catch(() => {});

  useEffect(() => {
    fetch("/api/session").catch(() => {}); // ensure the durable cookie
    fetch("/api/me")
      .then((r) => r.json())
      .then((d) => setMe(d.person))
      .catch(() => {});
    fetch("/api/diary")
      .then((r) => r.json())
      .then((d) => setDiary(d.entries ?? []))
      .catch(() => {});
    loadPoll();
    const id = setInterval(loadPoll, 4000); // refresh pitches + live tallies
    return () => clearInterval(id);
  }, []);

  const [photo, setPhoto] = useState<{ url: string; credit: string; pageUrl: string | null } | null>(null);
  const photoCity = state?.city;
  useEffect(() => {
    if (!photoCity) return;
    fetch(`/api/photo?city=${encodeURIComponent(photoCity)}`)
      .then((r) => r.json())
      .then((d) => setPhoto(d.photo))
      .catch(() => {});
  }, [photoCity]);

  async function vote(city: string) {
    localStorage.setItem("elango_handle", handle);
    await fetch("/api/vote", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ city, handle }),
    }).catch(() => {});
    loadPoll();
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    localStorage.setItem("elango_handle", handle);
    try {
      await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, handle }),
      });
      setDraft(""); // the reply arrives via the live feed
    } finally {
      setSending(false);
    }
  }

  async function support(kind: "coffee" | "bus" | "vote") {
    localStorage.setItem("elango_handle", handle);
    await fetch("/api/support", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind, handle }),
    }).catch(() => {});
  }

  useEffect(() => {
    const es = new EventSource("/api/stream");
    es.addEventListener("open", () => setConnected(true));
    es.addEventListener("snapshot", (e) => {
      const d = JSON.parse((e as MessageEvent).data);
      setState(d.state);
      setEvents(d.events);
    });
    es.addEventListener("update", (e) => {
      const d = JSON.parse((e as MessageEvent).data);
      if (d.state) setState(d.state);
      setEvents((prev) => {
        const bySeq = new Map(prev.map((ev) => [ev.seq, ev]));
        for (const ev of d.events ?? []) bySeq.set(ev.seq, ev);
        for (const am of d.amendments ?? []) bySeq.set(am.seq, am); // late voice etc.
        return [...bySeq.values()].sort((a, b) => a.seq - b.seq).slice(-60);
      });
    });
    es.onerror = () => setConnected(false);
    return () => es.close();
  }, []);

  const feed = useMemo(() => [...events].reverse(), [events]);
  const latest = feed[0];
  const theme = useMemo(
    () => themeFor(latest?.perceive.partOfDay ?? "night", latest?.perceive.weather ?? null),
    [latest?.perceive.partOfDay, latest?.perceive.weather],
  );
  const postcard = useMemo(() => feed.find((e) => e.hands)?.hands ?? null, [feed]);
  const lastEyes = useMemo(() => feed.find((e) => e.eyes)?.eyes ?? null, [feed]);

  return (
    <main
      className="mx-auto min-h-dvh max-w-6xl px-4 py-6 text-on-surface sm:px-6 sm:py-8"
      // Palette follows IST time + weather: overriding the real Tailwind tokens
      // here makes the whole bento — panels, map route, marker — recolour as the
      // day turns and the weather shifts.
      style={
        {
          "--color-primary": theme.primary,
          "--color-on-primary": theme.onPrimary,
          "--color-secondary": theme.secondary,
          "--color-on-secondary": theme.onSecondary,
          "--color-on-surface": theme.onSurface,
          "--color-on-surface-variant": theme.onSurfaceVariant,
          "--color-surface-container": theme.surfaceContainer,
          "--color-outline-variant": theme.outlineVariant,
          "--c-glass-bg": theme.glassBg,
          "--c-glass-border": theme.glassBorder,
          transition: "color 1.5s ease",
        } as React.CSSProperties
      }
    >
      {/* full-bleed sky that turns with IST time + weather */}
      <div
        aria-hidden
        className="fixed inset-0 -z-10"
        style={{ background: theme.background, transition: "background 1.5s ease" }}
      />

      <header className="mb-5 flex items-center justify-between gap-3">
        <h1 className="flex flex-wrap items-baseline gap-x-3 font-display text-2xl font-extrabold tracking-tight sm:text-3xl">
          <span>
            Elango <span className="font-normal text-on-surface-variant">· live</span>
          </span>
          {latest?.perceive.clock && (
            <span
              className="inline-flex items-center gap-1 font-mono text-sm font-medium"
              style={{ color: theme.accent }}
              title={`vibe: ${theme.mood}`}
            >
              <Icon name="schedule" className="!text-base" />
              {latest.perceive.clock}
            </span>
          )}
        </h1>
        <span
          className={`flex shrink-0 items-center gap-2 font-mono text-xs ${connected ? "text-primary" : "text-on-surface-variant"}`}
        >
          <span
            className={`h-2 w-2 rounded-full ${connected ? "bg-primary" : "bg-outline"}`}
            style={connected ? { boxShadow: `0 0 8px ${theme.primary}` } : undefined}
          />
          {connected ? "connected" : "offline"}
        </span>
      </header>

      <div className="space-y-4">
        {/* ── Alerts (full-width, only when active) ─────────────────────── */}
        {state?.needsHelp && (
          <div className="glass-panel flex flex-wrap items-center gap-3 rounded-2xl border-red-500/50 px-4 py-3 text-sm">
            <span className="flex items-center gap-1.5 font-semibold text-red-600">
              <Icon name="warning" className="!text-lg" /> Elango needs help!
            </span>
            <span className="text-on-surface-variant">{state.peril}</span>
            <div className="ml-auto flex gap-2">
              <button
                onClick={() => support("coffee")}
                className="flex items-center gap-1 rounded-full bg-secondary px-3 py-1.5 text-xs font-semibold text-on-secondary transition-transform active:scale-95"
              >
                <Icon name="local_cafe" className="!text-base" /> Coffee
              </button>
              <button
                onClick={() => support("bus")}
                className="flex items-center gap-1 rounded-full bg-primary px-3 py-1.5 text-xs font-semibold text-on-primary transition-transform active:scale-95"
              >
                <Icon name="directions_bus" className="!text-base" /> Bus
              </button>
            </div>
          </div>
        )}

        {state?.quest && (
          <div className="glass-panel flex flex-wrap items-center gap-1.5 rounded-2xl border-violet-500/40 px-4 py-2.5 text-sm text-violet-600">
            <Icon name="flag" className="!text-lg" />
            <span className="font-medium">Quest:</span>
            <span className="text-on-surface">{state.quest.text}</span>
            <span className="text-on-surface-variant">
              (→ {state.quest.targetCity}, by tick {state.quest.deadlineTick})
            </span>
          </div>
        )}

        {me && (
          <div className="glass-panel flex flex-wrap items-center gap-1.5 rounded-2xl border-primary/30 px-4 py-2.5 text-sm text-primary">
            <Icon name="person" className="!text-lg" />
            Welcome back, <span className="font-medium">{me.handle}</span>
            <span className="text-primary/70">({me.bond})</span>
            {me.summary && <span className="text-on-surface-variant"> — {me.summary}</span>}
          </div>
        )}

        {/* ── Tier 1 · Map hero + vitals cluster ────────────────────────── */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-4 lg:items-start">
          {/* Map — hero tile */}
          <section className="glass-panel overflow-hidden rounded-2xl p-2.5 lg:col-span-2">
            <div
              role="region"
              aria-label="Live map of Elango's journey across Tamil Nadu"
              className="relative h-[300px] w-full overflow-hidden rounded-xl ring-1 ring-inset ring-primary/15 sm:h-[380px] lg:h-[472px]"
            >
              <ElangoMap
                pos={state ? { lat: state.lat, lon: state.lon, city: state.city } : null}
                accent={theme.primary}
                dark={theme.mapDark}
              />
              {/* depth vignette — above tiles, never blocks map interaction */}
              <div
                aria-hidden
                className="pointer-events-none absolute inset-0 z-[450] rounded-xl"
                style={{ boxShadow: `inset 0 0 70px 12px ${theme.vignette}` }}
              />
            </div>
          </section>

          {/* Vitals — tiled stats + postcard */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:col-span-2 lg:content-start">
            {(photo || postcard) && (
              <div className="col-span-2 overflow-hidden rounded-2xl glass-panel sm:col-span-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={photo?.url ?? postcard!.dataUri}
                  alt={photo ? `${state?.city ?? "Current location"} street scene` : postcard!.caption}
                  className="h-36 w-full object-cover sm:h-40"
                  loading="lazy"
                />
                <div className="flex items-start gap-1.5 px-3 py-2 text-xs text-on-surface-variant">
                  <Icon name={photo ? "photo_camera" : "mail"} className="!text-sm shrink-0" />
                  <div>
                    {photo ? photo.credit : postcard!.caption}
                    {lastEyes && (
                      <span className="mt-0.5 flex items-center gap-1 italic text-on-surface-variant/80">
                        <Icon name="visibility" className="!text-sm" /> {lastEyes.observation}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )}

            <Stat icon="location_on" label="Where" value={state?.city ?? "—"} cap />
            <Stat icon={MOOD_ICON[state?.mood ?? ""] ?? "mood"} label="Mood" value={state?.mood ?? "—"} cap />

            {/* Energy — vitals tile with bar */}
            <div className="flex h-full flex-col justify-between rounded-2xl glass-panel p-3">
              <div className="flex items-center justify-between text-xs text-on-surface-variant">
                <span className="flex items-center gap-1">
                  <Icon name="bolt" className="!text-sm text-secondary" /> Energy
                </span>
                <span className="font-mono tabular-nums">{state ? Math.round(state.energy) : 0}%</span>
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-container">
                <div
                  className="h-full rounded-full bg-secondary transition-all duration-500"
                  style={{ width: `${state?.energy ?? 0}%` }}
                />
              </div>
            </div>

            <Stat
              icon="device_thermostat"
              label="Weather"
              cap
              value={
                latest?.perceive.weather
                  ? `${latest.perceive.weather}${latest.perceive.tempC != null ? `, ${Math.round(latest.perceive.tempC)}°C` : ""}`
                  : "—"
              }
            />
            <Stat icon="dark_mode" label="Moon" value={latest?.perceive.moon ?? "—"} cap />
            <Stat
              icon="speed"
              label="Speed"
              value={latest?.act.speedKmh != null ? `${latest.act.speedKmh} km/h` : "—"}
            />
            <Stat
              icon="traffic"
              label="Traffic"
              cap
              value={
                latest?.act.traffic
                  ? `${latest.act.traffic}${latest.act.etaMin ? ` · ETA ${latest.act.etaMin}m` : ""}`
                  : "—"
              }
            />
            <Stat icon="distance" label="Distance" value={`${state ? Math.round(state.totalKm) : 0} km`} />
            <Stat icon="timer" label="Ticks" value={`${state?.tickCount ?? 0}`} />
          </div>
        </div>

        {/* ── Tier 2 · Story feed + narrative + interaction ─────────────── */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3 lg:items-start">
          {/* Story feed */}
          <section className="rounded-2xl glass-panel p-4 lg:col-span-1">
            <h2 className="mb-3 flex items-center gap-1.5 font-mono text-xs font-semibold uppercase tracking-widest text-on-surface-variant">
              <Icon name="auto_stories" className="!text-sm" /> Story feed
            </h2>
            <ul className="no-scrollbar max-h-[360px] space-y-2 overflow-y-auto pr-1 lg:max-h-[640px]">
              {feed.map((e) =>
                e.perceive.chat ? (
                  <li
                    key={e.seq}
                    className="rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 text-sm"
                  >
                    <div className="flex items-center gap-1.5 text-indigo-600">
                      <Icon name="chat_bubble" className="!text-sm" />
                      <span className="font-medium">{e.perceive.chat.handle}</span>:{" "}
                      <span className="text-on-surface">{e.perceive.chat.message}</span>
                    </div>
                    <div className={`mt-1 ${e.voice ? "text-on-surface" : "italic text-on-surface-variant"}`}>
                      ↳ {lineOf(e)}
                      {!e.voice && (
                        <Icon name="more_horiz" className="ml-1 !text-sm align-middle text-on-surface-variant" />
                      )}
                    </div>
                    {e.perceive.memory && e.perceive.memory.length > 0 && (
                      <div className="mt-1 flex items-center gap-1 text-xs text-on-surface-variant">
                        <Icon name="psychology" className="!text-sm" /> {e.perceive.memory.join(" · ")}
                      </div>
                    )}
                  </li>
                ) : (
                  <li
                    key={e.seq}
                    className="rounded-xl border border-outline-variant/60 bg-surface-container/40 px-3 py-2 text-sm"
                  >
                    <div className="mb-0.5 flex items-center gap-2 font-mono text-[10px] uppercase tracking-wide text-on-surface-variant">
                      <span>{e.perceive.partOfDay}</span>
                      <span className="text-on-surface-variant/60">·</span>
                      <span className="truncate">{e.perceive.city}</span>
                    </div>
                    <span className={e.voice ? "text-on-surface" : "text-on-surface/90"}>
                      {e.world && (
                        <span
                          className={`mr-1.5 rounded-full border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide ${BEAT_STYLE[e.world.beat] ?? "border-outline text-on-surface-variant"}`}
                        >
                          {e.world.beat}
                        </span>
                      )}
                      {lineOf(e)}
                      <span
                        className="ml-1.5 inline-flex items-center gap-0.5 align-middle font-mono text-[10px] text-on-surface-variant/70"
                        title={e.voice ? `generated by ${e.voice.model}` : "instant template (no LLM)"}
                      >
                        <Icon name={e.voice ? "psychology" : "settings"} className="!text-xs" />
                        {e.voice ? e.voice.model : "template"}
                      </span>
                    </span>
                  </li>
                ),
              )}
            </ul>
          </section>

          {/* Narrative + chat + poll */}
          <div className="space-y-4 lg:col-span-2">
            {/* Narrative — Elango's current voice, the storytelling centrepiece */}
            <section className="rounded-2xl glass-panel p-5">
              <div className="mb-2 flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-on-surface-variant">
                <Icon name="record_voice_over" className="!text-sm text-primary" />
                Now
                {latest?.voice && (
                  <span className="inline-flex items-center gap-1 text-primary/80">
                    <Icon name="graphic_eq" className="!text-sm" /> voice
                  </span>
                )}
                {latest && !latest.voice && latest.decide.route?.includes("voice") && (
                  <span className="inline-flex items-center gap-1">
                    <Icon name="more_horiz" className="!text-sm" /> voice…
                  </span>
                )}
              </div>
              <p className="flex items-start gap-2 text-xl leading-relaxed sm:text-2xl">
                <Icon
                  name={latest ? (MOOD_ICON[latest.decide.mood] ?? "circle") : "circle"}
                  className="!text-2xl shrink-0 translate-y-1 text-primary"
                />
                <span>{latest ? lineOf(latest) : "Waking up…"}</span>
              </p>
            </section>

            {/* Chat */}
            <section className="rounded-2xl glass-panel p-4">
              <form onSubmit={send} className="flex flex-wrap gap-2 sm:flex-nowrap">
                <input
                  value={handle}
                  onChange={(e) => setHandle(e.target.value)}
                  placeholder="your name"
                  aria-label="Your name"
                  autoComplete="nickname"
                  className="w-full rounded-full border border-outline-variant bg-surface-container px-4 py-2.5 text-sm text-on-surface placeholder:text-on-surface-variant/60 focus:border-primary focus:outline-none sm:w-32"
                />
                <input
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="say something to Elango…"
                  aria-label="Message to Elango"
                  className="min-w-0 flex-1 rounded-full border border-outline-variant bg-surface-container px-4 py-2.5 text-sm text-on-surface placeholder:text-on-surface-variant/60 focus:border-primary focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={sending || !draft.trim()}
                  className="flex items-center justify-center gap-1 rounded-full bg-primary px-5 py-2.5 text-sm font-semibold text-on-primary transition-transform active:scale-95 disabled:opacity-40"
                >
                  {sending ? <Icon name="more_horiz" /> : <><Icon name="send" className="!text-base" /> Send</>}
                </button>
              </form>
              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-on-surface-variant">
                <span>Support Elango:</span>
                <button
                  onClick={() => support("coffee")}
                  className="flex items-center gap-1 rounded-full border border-outline-variant px-3 py-1.5 transition-colors hover:border-secondary hover:text-secondary"
                >
                  <Icon name="local_cafe" className="!text-base" /> Coffee
                </button>
                <button
                  onClick={() => support("bus")}
                  className="flex items-center gap-1 rounded-full border border-outline-variant px-3 py-1.5 transition-colors hover:border-primary hover:text-primary"
                >
                  <Icon name="directions_bus" className="!text-base" /> Bus
                </button>
              </div>
            </section>

            {/* Poll — steer the route */}
            {poll && poll.candidates.length > 0 && (
              <section className="rounded-2xl glass-panel border-primary/30 p-4">
                <div className="mb-3 flex flex-wrap items-center gap-1.5 text-sm font-medium text-primary">
                  <Icon name="how_to_vote" className="!text-lg" /> Where to after {poll.forCity}?
                  <span className="text-on-surface-variant">— you decide</span>
                </div>
                <div className="grid gap-2 sm:grid-cols-3">
                  {poll.candidates.map((c) => (
                    <button
                      key={c.city}
                      onClick={() => vote(c.city)}
                      className="rounded-xl border border-outline-variant bg-surface-container/60 p-3 text-left transition-colors hover:border-primary"
                    >
                      <div className="flex items-baseline justify-between gap-1">
                        <span className="font-medium text-on-surface">{c.city}</span>
                        <span className="flex shrink-0 items-center gap-0.5 font-mono text-xs tabular-nums text-primary">
                          {c.votes} <Icon name="arrow_drop_up" className="!text-base" />
                        </span>
                      </div>
                      <p className="mt-1 text-xs leading-snug text-on-surface-variant">{c.pitch}</p>
                      <span className="mt-1 flex items-center gap-1 text-[10px] text-on-surface-variant/70">
                        <Icon name={c.source === "llm" ? "psychology" : "edit_note"} className="!text-sm" />
                        {c.source === "llm" ? "model" : "note"}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>

        {/* ── Diary ─────────────────────────────────────────────────────── */}
        {diary.length > 0 && (
          <section className="rounded-2xl glass-panel p-4">
            <h2 className="mb-3 flex items-center gap-1.5 font-mono text-xs font-semibold uppercase tracking-widest text-on-surface-variant">
              <Icon name="book_5" className="!text-sm" /> Diary
            </h2>
            <ul className="grid gap-2 sm:grid-cols-2">
              {diary.map((d) => (
                <li
                  key={d.id}
                  className="rounded-xl border border-secondary/40 bg-surface-container/40 px-3 py-2 text-sm text-on-surface/90"
                >
                  <span className="mr-2 font-mono text-xs text-on-surface-variant">{d.day}</span>
                  {d.text}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </main>
  );
}

function Stat({
  icon,
  label,
  value,
  cap = false,
}: {
  icon: string;
  label: string;
  value: string;
  cap?: boolean;
}) {
  return (
    <div className="flex h-full flex-col rounded-2xl glass-panel p-3">
      <div className="flex items-center gap-1 text-xs text-on-surface-variant">
        <Icon name={icon} className="!text-sm" /> {label}
      </div>
      <div className={`mt-0.5 font-display text-lg font-semibold tabular-nums ${cap ? "capitalize" : ""}`}>
        {value}
      </div>
    </div>
  );
}
