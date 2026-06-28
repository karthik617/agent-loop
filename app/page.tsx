"use client";

import { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { themeFor } from "@/lib/theme";
import type { BotMarker, EncounterPin } from "./ElangoMap";

// Leaflet touches `window`, so load the map client-side only.
const ElangoMap = dynamic(() => import("./ElangoMap"), {
  ssr: false,
  loading: () => <div className="h-full w-full animate-pulse bg-surface-container" />,
});

type State = {
  botId: string;
  city: string;
  mood: string;
  energy: number;
  totalKm: number;
  tickCount: number;
  lat: number;
  lon: number;
  quest: { text: string; targetCity: string; deadlineTick: number } | null;
  needsHelp: boolean;
  peril: string | null;
  // life FSM + transport (Phase 17)
  lifeState?: string;
  toCity?: string;
  currentMode?: string;
  currentActivity?: string | null;
};

type BotMeta = {
  slug: string;
  name: string;
  archetype: string;
  color: string;
  icon: string;
  homeCity: string;
  systemPrompt?: string;
};

type Scenario = { key: string; kind: string; participants: string[]; targetCity: string | null; title: string };

type Rel = { a: string; b: string; kind: string; bond: number; note: string | null };

type Event = {
  seq: number;
  ts: string;
  kind: string;
  botId: string;
  participants?: string[] | null;
  perceive: {
    city: string;
    partOfDay: string;
    lat: number;
    lon: number;
    weather: string | null;
    tempC: number | null;
    moon: string;
    clock?: string;
    whereabouts?: string;
    memory?: string[];
    chat?: { handle: string; message: string; sessionId: string };
  };
  decide: { mood: string; intent: string; route: string[]; narrate?: boolean };
  act: {
    storyTemplate: string;
    energy: number;
    movedKm: number;
    speedKmh?: number;
    traffic?: string;
    etaMin?: number | null;
  };
  voice: { text: string; model: string; ms: number; source?: string; lines?: { speaker: string; text: string }[] } | null;
  world: { beat: string; text: string; score: number } | null;
  hands: { dataUri: string; caption: string } | null;
  eyes: { observation: string; model: string } | null;
};

function Icon({ name, className = "" }: { name: string; className?: string }) {
  return (
    <span aria-hidden className={`material-symbols-outlined ${className}`}>
      {name}
    </span>
  );
}

const BEAT_STYLE: Record<string, string> = {
  reaction: "bg-rose-500/15 border-rose-500/40 text-rose-600",
  mood: "bg-amber-500/15 border-amber-500/40 text-amber-600",
  detour: "bg-primary/15 border-primary/40 text-primary",
  quest: "bg-violet-500/15 border-violet-500/40 text-violet-600",
  stakes: "bg-red-500/20 border-red-500/50 text-red-600",
};

const MOOD_ICON: Record<string, string> = {
  content: "sentiment_satisfied",
  delighted: "sentiment_very_satisfied",
  weary: "sentiment_stressed",
  sleepy: "bedtime",
};

const DEFAULT_META: Omit<BotMeta, "slug"> = {
  name: "Elango",
  archetype: "wanderer",
  color: "#f4a261",
  icon: "directions_walk",
  homeCity: "Chennai",
};

function lineOf(e: Event): string {
  return e.voice?.text || e.act.storyTemplate;
}

/** The character's real line if it has landed; otherwise a quiet "writing…" cue —
 *  never the canned template sentence. The user prefers waiting (10–50s) for a real
 *  line to ever reading a fabricated one. */
function PendingLine({ verb = "writing" }: { verb?: string }) {
  return (
    <span className="inline-flex items-center gap-1 italic text-on-surface-variant/70">
      <Icon name="more_horiz" className="!text-sm animate-pulse" />
      {verb}…
    </span>
  );
}

/** Whether a feed row should be shown. A calm in-between tick the worker chose NOT to
 *  narrate (narrate === false, no voice) is hidden, so the feed reads as a stream of
 *  real, lived moments rather than an hourly template log. Legacy rows (narrate
 *  undefined) and every non-tick kind are always shown. */
function shown(e: Event): boolean {
  if ((e.kind === "tick" || e.kind === "world") && e.decide?.narrate === false && !e.voice) return false;
  return true;
}

/** A concise "where is this bot" label — while travelling, show how + where to, not the
 *  stale origin city (Phase 17). Dwelling shows the city they're actually in. */
function whereLabel(s: { lifeState?: string; toCity?: string; currentMode?: string; city: string }): string {
  if (s.lifeState === "TRAVELING" && s.toCity && s.toCity !== s.city) {
    return `${s.currentMode ?? "en route"} → ${s.toCity}`;
  }
  return s.city;
}

/** The in-world date/time of an event — its own clock label, else the wall-clock stamp. */
function whenOf(e: Event): string {
  if (e.perceive.clock) return e.perceive.clock;
  try {
    return new Date(e.ts).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
  } catch {
    return "";
  }
}

/** A small, right-aligned timestamp for a feed row, so the feed reads as a timeline. */
function Stamp({ e }: { e: Event }) {
  const w = whenOf(e);
  if (!w) return null;
  return (
    <span className="ml-auto shrink-0 whitespace-nowrap font-mono text-[10px] font-normal normal-case text-on-surface-variant/60" title="in-world time">
      {w}
    </span>
  );
}

const byId = <T extends { botId?: string; slug?: string }>(arr: T[], key: "botId" | "slug") =>
  Object.fromEntries(arr.map((x) => [x[key], x])) as Record<string, T>;

export default function Home() {
  const [statesById, setStatesById] = useState<Record<string, State>>({});
  const [bots, setBots] = useState<BotMeta[]>([]);
  const [relationships, setRelationships] = useState<Rel[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [connected, setConnected] = useState(false);
  const [focusBotId, setFocusBotId] = useState<string | null>(null);
  const [director, setDirector] = useState<{ mood: string } | null>(null);
  const [scenarios, setScenarios] = useState<Scenario[]>([]);

  const [handle, setHandle] = useState<string>(() =>
    typeof window !== "undefined" ? localStorage.getItem("elango_handle") || "" : "",
  );
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [recipient, setRecipient] = useState<string>("elango");

  const [me, setMe] = useState<{ handle: string; bond: string; summary: string } | null>(null);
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
    fetch("/api/session").catch(() => {});
    fetch("/api/me").then((r) => r.json()).then((d) => setMe(d.person)).catch(() => {});
    loadPoll();
    const id = setInterval(loadPoll, 4000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const es = new EventSource("/api/stream");
    es.addEventListener("open", () => setConnected(true));
    es.addEventListener("snapshot", (e) => {
      const d = JSON.parse((e as MessageEvent).data);
      setStatesById(byId<State>(d.states ?? [], "botId"));
      setBots(d.bots ?? []);
      setRelationships(d.relationships ?? []);
      setEvents(d.events ?? []);
      if (d.director) setDirector(d.director);
      if (d.scenarios) setScenarios(d.scenarios);
    });
    es.addEventListener("update", (e) => {
      const d = JSON.parse((e as MessageEvent).data);
      if (d.director) setDirector(d.director);
      if (d.scenarios) setScenarios(d.scenarios);
      if (d.states) setStatesById((prev) => ({ ...prev, ...byId<State>(d.states, "botId") }));
      setEvents((prev) => {
        const bySeq = new Map(prev.map((ev) => [ev.seq, ev]));
        for (const ev of d.events ?? []) bySeq.set(ev.seq, ev);
        for (const am of d.amendments ?? []) bySeq.set(am.seq, am);
        return [...bySeq.values()].sort((a, b) => a.seq - b.seq).slice(-120);
      });
    });
    es.onerror = () => setConnected(false);
    return () => es.close();
  }, []);

  const botsMap = useMemo(() => byId<BotMeta>(bots, "slug"), [bots]);
  const meta = (id: string): BotMeta => botsMap[id] ?? { slug: id, ...DEFAULT_META, name: id === "elango" ? "Elango" : id };

  const feed = useMemo(() => [...events].reverse(), [events]);
  const latest = feed[0];
  // Theme follows the latest *tick* with a real time-of-day — message/scenario/
  // encounter events carry no partOfDay, so they must not drag the whole UI to night.
  const themeBeat = useMemo(() => feed.find((e) => e.perceive.partOfDay), [feed]);
  const theme = useMemo(
    () => themeFor(themeBeat?.perceive.partOfDay ?? "night", themeBeat?.perceive.weather ?? null),
    [themeBeat?.perceive.partOfDay, themeBeat?.perceive.weather],
  );

  // the focused bot (or the anchor) drives the vitals panel
  const focus = focusBotId ?? "elango";
  const focusState = statesById[focus] ?? Object.values(statesById)[0] ?? null;
  const latestOf = (id: string) => feed.find((e) => e.botId === id && (e.act?.speedKmh != null || e.perceive.weather != null));
  const focusLatest = latestOf(focus) ?? latest;

  const mapBots: BotMarker[] = useMemo(
    () =>
      Object.values(statesById).map((s) => {
        const m = meta(s.botId);
        return { botId: s.botId, name: m.name, lat: s.lat, lon: s.lon, city: s.city, color: m.color, icon: m.icon };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [statesById, botsMap],
  );

  // the few most-recent meetings (feed is already bounded + newest-first)
  const encounters: EncounterPin[] = useMemo(
    () =>
      feed
        .filter((e) => e.kind === "encounter")
        .slice(0, 4)
        .map((e) => ({ id: e.seq, lat: e.perceive.lat, lon: e.perceive.lon, label: e.act.storyTemplate })),
    [feed],
  );

  const visibleFeed = useMemo(
    () =>
      feed
        .filter(shown) // hide silent in-between ticks → the feed is all real, narrated moments
        .filter((e) => (focusBotId ? e.botId === focusBotId || e.participants?.includes(focusBotId) : true)),
    [feed, focusBotId],
  );

  const relsOf = (id: string) =>
    relationships.filter((r) => r.a === id).map((r) => `${r.kind} of ${meta(r.b).name}`);

  async function vote(city: string) {
    localStorage.setItem("elango_handle", handle);
    await fetch("/api/vote", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ city, handle }),
    }).catch(() => {});
    loadPoll();
  }

  async function send(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    localStorage.setItem("elango_handle", handle);
    try {
      await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, handle, bot: recipient }),
      });
      setDraft("");
    } finally {
      setSending(false);
    }
  }

  async function support(kind: "coffee" | "bus") {
    localStorage.setItem("elango_handle", handle);
    await fetch("/api/support", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind, handle, bot: focus }),
    }).catch(() => {});
  }

  const cast = Object.values(statesById);
  const focusName = meta(focus).name;

  return (
    <main
      className="mx-auto min-h-dvh max-w-6xl px-4 py-6 text-on-surface sm:px-6 sm:py-8"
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
      <div aria-hidden className="fixed inset-0 -z-10" style={{ background: theme.background, transition: "background 1.5s ease" }} />

      <header className="mb-5 flex items-center justify-between gap-3">
        <h1 className="flex flex-wrap items-baseline gap-x-3 font-display text-2xl font-extrabold tracking-tight sm:text-3xl">
          <span>
            Elango & the cast <span className="font-normal text-on-surface-variant">· live</span>
          </span>
          {latest?.perceive.clock && (
            <span className="inline-flex items-center gap-1 font-mono text-sm font-medium" style={{ color: theme.accent }} title={`vibe: ${theme.mood}`}>
              <Icon name="schedule" className="!text-base" />
              {latest.perceive.clock}
            </span>
          )}
          {director?.mood && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-400/15 px-2 py-0.5 font-mono text-xs font-medium text-amber-600" title="the director's current temperament">
              <Icon name="theaters" className="!text-sm" /> director: {director.mood}
            </span>
          )}
        </h1>
        <span className={`flex shrink-0 items-center gap-2 font-mono text-xs ${connected ? "text-primary" : "text-on-surface-variant"}`}>
          <span className={`h-2 w-2 rounded-full ${connected ? "bg-primary" : "bg-outline"}`} style={connected ? { boxShadow: `0 0 8px ${theme.primary}` } : undefined} />
          {connected ? "connected" : "offline"}
        </span>
      </header>

      <div className="space-y-4">
        {/* alert: the focused bot needs help */}
        {focusState?.needsHelp && (
          <div className="glass-panel flex flex-wrap items-center gap-3 rounded-2xl border-red-500/50 px-4 py-3 text-sm">
            <span className="flex items-center gap-1.5 font-semibold text-red-600">
              <Icon name="warning" className="!text-lg" /> {focusName} needs help!
            </span>
            <span className="text-on-surface-variant">{focusState.peril}</span>
            <div className="ml-auto flex gap-2">
              <button onClick={() => support("coffee")} className="flex items-center gap-1 rounded-full bg-secondary px-3 py-1.5 text-xs font-semibold text-on-secondary transition-transform active:scale-95">
                <Icon name="local_cafe" className="!text-base" /> Coffee
              </button>
              <button onClick={() => support("bus")} className="flex items-center gap-1 rounded-full bg-primary px-3 py-1.5 text-xs font-semibold text-on-primary transition-transform active:scale-95">
                <Icon name="directions_bus" className="!text-base" /> Bus
              </button>
            </div>
          </div>
        )}

        {/* Tier 1 · map hero + cast roster */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-4 lg:items-start">
          <section className="glass-panel overflow-hidden rounded-2xl p-2.5 lg:col-span-3">
            <div role="region" aria-label="Live map of the cast across Tamil Nadu" className="relative h-[320px] w-full overflow-hidden rounded-xl ring-1 ring-inset ring-primary/15 sm:h-[420px] lg:h-[520px]">
              <ElangoMap bots={mapBots} encounters={encounters} focusBotId={focusBotId} accent={theme.primary} dark={theme.mapDark} onSelectBot={setFocusBotId} />
              <div aria-hidden className="pointer-events-none absolute inset-0 z-[450] rounded-xl" style={{ boxShadow: `inset 0 0 70px 12px ${theme.vignette}` }} />
            </div>
          </section>

          {/* Cast roster */}
          <section className="rounded-2xl glass-panel p-3 lg:col-span-1">
            <h2 className="mb-2 flex items-center justify-between font-mono text-xs font-semibold uppercase tracking-widest text-on-surface-variant">
              <span className="flex items-center gap-1.5"><Icon name="groups" className="!text-sm" /> Cast</span>
              {focusBotId && (
                <button onClick={() => setFocusBotId(null)} className="text-[10px] normal-case text-primary hover:underline">clear</button>
              )}
            </h2>
            <ul className="no-scrollbar max-h-[480px] space-y-1.5 overflow-y-auto pr-1">
              {cast.map((s) => {
                const m = meta(s.botId);
                const active = focusBotId === s.botId;
                return (
                  <li key={s.botId}>
                    <button
                      onClick={() => setFocusBotId(active ? null : s.botId)}
                      className={`flex w-full items-center gap-2 rounded-xl border px-2.5 py-2 text-left text-sm transition-colors ${active ? "border-primary bg-primary/10" : "border-outline-variant/50 hover:border-primary/50"}`}
                    >
                      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full" style={{ background: m.color, color: "#0b1326" }}>
                        <Icon name={m.icon} className="!text-base" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1 font-medium">
                          {m.name}
                          {s.needsHelp && <Icon name="warning" className="!text-sm text-red-500" />}
                        </span>
                        <span className="block truncate text-xs text-on-surface-variant">
                          {whereLabel(s)} · {s.mood}
                        </span>
                        {relsOf(s.botId)[0] && (
                          <span className="block truncate text-[10px] text-on-surface-variant/70">{relsOf(s.botId)[0]}</span>
                        )}
                      </span>
                      <span className="font-mono text-[10px] tabular-nums text-on-surface-variant">{Math.round(s.energy)}%</span>
                    </button>
                  </li>
                );
              })}
              {!cast.length && <li className="px-2 py-4 text-center text-xs text-on-surface-variant">waking up…</li>}
            </ul>
          </section>
        </div>

        {/* Tier 1.5 · focused-bot vitals */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Stat icon="badge" label="Following" value={focusName} cap />
          <Stat icon="location_on" label="Where" value={focusState ? whereLabel(focusState) : "—"} cap />
          <Stat icon={MOOD_ICON[focusState?.mood ?? ""] ?? "mood"} label="Mood" value={focusState?.mood ?? "—"} cap />
          <div className="flex h-full flex-col justify-between rounded-2xl glass-panel p-3">
            <div className="flex items-center justify-between text-xs text-on-surface-variant">
              <span className="flex items-center gap-1"><Icon name="bolt" className="!text-sm text-secondary" /> Energy</span>
              <span className="font-mono tabular-nums">{focusState ? Math.round(focusState.energy) : 0}%</span>
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-container">
              <div className="h-full rounded-full bg-secondary transition-all duration-500" style={{ width: `${focusState?.energy ?? 0}%` }} />
            </div>
          </div>
          <Stat icon="device_thermostat" label="Weather" cap value={focusLatest?.perceive.weather ? `${focusLatest.perceive.weather}${focusLatest.perceive.tempC != null ? `, ${Math.round(focusLatest.perceive.tempC)}°C` : ""}` : "—"} />
          <Stat icon="distance" label="Distance" value={`${focusState ? Math.round(focusState.totalKm) : 0} km`} />
        </div>

        {/* focused-bot quest */}
        {focusState?.quest && (
          <div className="glass-panel flex flex-wrap items-center gap-1.5 rounded-2xl border-violet-500/40 px-4 py-2.5 text-sm text-violet-600">
            <Icon name="flag" className="!text-lg" />
            <span className="font-medium">{focusName}&apos;s quest:</span>
            <span className="text-on-surface">{focusState.quest.text}</span>
            <span className="text-on-surface-variant">(→ {focusState.quest.targetCity})</span>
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

        {/* Tier 2 · world feed + interaction */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3 lg:items-start">
          {/* World feed */}
          <section className="rounded-2xl glass-panel p-4 lg:col-span-2">
            <h2 className="mb-3 flex items-center gap-1.5 font-mono text-xs font-semibold uppercase tracking-widest text-on-surface-variant">
              <Icon name="public" className="!text-sm" /> World feed{focusBotId ? ` · ${focusName}` : ""}
            </h2>
            <ul className="no-scrollbar max-h-[560px] space-y-2 overflow-y-auto pr-1">
              {visibleFeed.map((e) => (
                <FeedRow key={e.seq} e={e} meta={meta} />
              ))}
            </ul>
          </section>

          {/* Interaction */}
          <div className="space-y-4 lg:col-span-1">
            <section className="rounded-2xl glass-panel p-5">
              <div className="mb-2 flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-on-surface-variant">
                <Icon name="record_voice_over" className="!text-sm text-primary" /> Now
              </div>
              <p className="flex items-start gap-2 text-lg leading-relaxed sm:text-xl">
                <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: meta(latest?.botId ?? "elango").color }} />
                <span>{latest ? lineOf(latest) : "Waking up…"}</span>
              </p>
            </section>

            <section className="rounded-2xl glass-panel p-4">
              <form onSubmit={send} className="space-y-2">
                <div className="flex gap-2">
                  <input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="your name" aria-label="Your name" autoComplete="nickname" className="w-28 rounded-full border border-outline-variant bg-surface-container px-4 py-2.5 text-sm text-on-surface placeholder:text-on-surface-variant/60 focus:border-primary focus:outline-none" />
                  <select value={recipient} onChange={(e) => setRecipient(e.target.value)} aria-label="Who to talk to" className="min-w-0 flex-1 rounded-full border border-outline-variant bg-surface-container px-3 py-2.5 text-sm text-on-surface focus:border-primary focus:outline-none">
                    {cast.map((s) => (
                      <option key={s.botId} value={s.botId}>to {meta(s.botId).name}</option>
                    ))}
                    {!cast.length && <option value="elango">to Elango</option>}
                  </select>
                </div>
                <div className="flex gap-2">
                  <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={`say something to ${meta(recipient).name}…`} aria-label="Message" className="min-w-0 flex-1 rounded-full border border-outline-variant bg-surface-container px-4 py-2.5 text-sm text-on-surface placeholder:text-on-surface-variant/60 focus:border-primary focus:outline-none" />
                  <button type="submit" disabled={sending || !draft.trim()} className="flex items-center justify-center gap-1 rounded-full bg-primary px-5 py-2.5 text-sm font-semibold text-on-primary transition-transform active:scale-95 disabled:opacity-40">
                    {sending ? <Icon name="more_horiz" /> : <Icon name="send" className="!text-base" />}
                  </button>
                </div>
              </form>
            </section>

            {poll && poll.candidates.length > 0 && (
              <section className="rounded-2xl glass-panel border-primary/30 p-4">
                <div className="mb-3 flex flex-wrap items-center gap-1.5 text-sm font-medium text-primary">
                  <Icon name="how_to_vote" className="!text-lg" /> Where to after {poll.forCity}?
                </div>
                <div className="grid gap-2">
                  {poll.candidates.map((c) => (
                    <button key={c.city} onClick={() => vote(c.city)} className="rounded-xl border border-outline-variant bg-surface-container/60 p-3 text-left transition-colors hover:border-primary">
                      <div className="flex items-baseline justify-between gap-1">
                        <span className="font-medium text-on-surface">{c.city}</span>
                        <span className="flex shrink-0 items-center gap-0.5 font-mono text-xs tabular-nums text-primary">{c.votes} <Icon name="arrow_drop_up" className="!text-base" /></span>
                      </div>
                      <p className="mt-1 text-xs leading-snug text-on-surface-variant">{c.pitch}</p>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>

        {/* ── Director's stage: what the orchestrator is doing + the cast in detail ── */}
        <section className="rounded-2xl glass-panel p-4">
          <h2 className="mb-3 flex flex-wrap items-center gap-2 font-mono text-xs font-semibold uppercase tracking-widest text-on-surface-variant">
            <Icon name="theaters" className="!text-sm text-amber-500" /> Director&apos;s stage
            {director?.mood && (
              <span className="rounded-full bg-amber-400/15 px-2 py-0.5 normal-case text-amber-600">
                feeling {director.mood}
              </span>
            )}
            <span className="font-normal normal-case text-on-surface-variant/70">
              {director ? moodIntent(director.mood) : "watching the world…"}
            </span>
          </h2>

          {/* what it's running right now */}
          {scenarios.length > 0 ? (
            <ul className="mb-4 space-y-1.5">
              {scenarios.map((sc) => (
                <li
                  key={sc.key}
                  className="flex flex-wrap items-center gap-1.5 rounded-xl border-l-4 border-amber-400/60 bg-amber-400/10 px-3 py-1.5 text-sm"
                >
                  <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-amber-600">
                    {sc.kind}
                  </span>
                  <span className="text-on-surface">{sc.title}</span>
                  {sc.participants.map((p) => (
                    <Chip key={p} m={meta(p)} />
                  ))}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mb-4 text-sm italic text-on-surface-variant">
              No arcs running — the cast is living freely while the director mulls its next move.
            </p>
          )}

          {/* the whole cast, in detail */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {cast.map((s) => (
              <CharacterCard
                key={s.botId}
                s={s}
                m={meta(s.botId)}
                tick={
                  // prefer their latest REAL spoken line; fall back to the latest tick for intent
                  feed.find((e) => e.botId === s.botId && e.kind === "tick" && !!e.voice) ??
                  feed.find((e) => e.botId === s.botId && e.kind === "tick")
                }
                rels={relsOf(s.botId)}
                onFocus={() => setFocusBotId(focusBotId === s.botId ? null : s.botId)}
                focused={focusBotId === s.botId}
              />
            ))}
            {!cast.length && (
              <p className="text-sm italic text-on-surface-variant">The world is waking up…</p>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}

/** A bot colour chip + name. */
function Chip({ m }: { m: BotMeta }) {
  return (
    <span className="inline-flex items-center gap-1 font-medium" style={{ color: m.color }}>
      <span className="h-2 w-2 rounded-full" style={{ background: m.color }} />
      {m.name}
    </span>
  );
}

function FeedRow({ e, meta }: { e: Event; meta: (id: string) => BotMeta }) {
  // Encounter — a two-voice meeting
  if (e.kind === "encounter") {
    const parts = (e.participants ?? []).map(meta);
    return (
      <li className="rounded-xl border border-fuchsia-500/30 bg-fuchsia-500/10 px-3 py-2 text-sm">
        <div className="mb-1 flex items-center gap-1.5 text-fuchsia-600">
          <Icon name="forum" className="!text-sm" />
          {parts.map((m, i) => (
            <span key={m.slug} className="inline-flex items-center gap-1">
              {i > 0 && <span className="text-on-surface-variant">×</span>}
              <Chip m={m} />
            </span>
          ))}
          <span className="text-on-surface-variant">· {e.perceive.city}</span>
          <Stamp e={e} />
        </div>
        {e.voice?.lines?.length ? (
          <div className="space-y-0.5">
            {e.voice.lines.map((ln, i) => (
              <div key={i} className="text-on-surface">
                <span className="font-medium">{ln.speaker}:</span> {ln.text}
              </div>
            ))}
          </div>
        ) : e.voice ? (
          <div className="text-on-surface">{e.voice.text}</div>
        ) : (
          <PendingLine verb="talking" />
        )}
      </li>
    );
  }

  // Remote message — one bot writing to a faraway other (Phase 16)
  if (e.kind === "message") {
    const parts = (e.participants ?? []).map(meta);
    const medium = e.perceive.memory?.[0] ?? "a message";
    return (
      <li className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-sm">
        <div className="mb-1 flex flex-wrap items-center gap-1.5 text-sky-600">
          <Icon name="mail" className="!text-sm" />
          {parts[0] && <Chip m={parts[0]} />}
          <span className="text-on-surface-variant">→</span>
          {parts[1] && <Chip m={parts[1]} />}
          <span className="text-on-surface-variant">· {medium} · {e.perceive.city}</span>
          <Stamp e={e} />
        </div>
        <div className={e.voice ? "text-on-surface italic" : "italic text-on-surface-variant"}>
          {e.voice ? e.voice.text : <PendingLine />}
        </div>
      </li>
    );
  }

  // Orchestrator scenario — the "director"
  if (e.kind === "scenario") {
    return (
      <li className="rounded-xl border-l-4 border-amber-400/70 bg-amber-400/10 px-3 py-2 text-sm">
        <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-widest text-amber-600">
          <Icon name="theaters" className="!text-sm" /> Director
          <Stamp e={e} />
        </div>
        <div className="mt-0.5 italic text-on-surface">{e.act.storyTemplate}</div>
      </li>
    );
  }

  // Chat
  const m = meta(e.botId);
  if (e.perceive.chat) {
    return (
      <li className="rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 text-sm">
        <div className="flex items-center gap-1.5 text-indigo-600">
          <Icon name="chat_bubble" className="!text-sm" />
          <span className="font-medium">{e.perceive.chat.handle}</span> → <Chip m={m} />
          <Stamp e={e} />
        </div>
        <div className="mt-0.5 text-on-surface">“{e.perceive.chat.message}”</div>
        <div className={`mt-1 ${e.voice ? "text-on-surface" : "italic text-on-surface-variant"}`}>
          ↳ {lineOf(e)}
          {!e.voice && <Icon name="more_horiz" className="ml-1 !text-sm align-middle" />}
        </div>
      </li>
    );
  }

  // Normal tick / beat
  return (
    <li className="rounded-xl border border-outline-variant/60 bg-surface-container/40 px-3 py-2 text-sm" style={{ borderLeft: `3px solid ${m.color}` }}>
      <div className="mb-0.5 flex items-center gap-2 font-mono text-[10px] uppercase tracking-wide text-on-surface-variant">
        <Chip m={m} />
        <span className="text-on-surface-variant/60">·</span>
        <span className="truncate">{e.perceive.whereabouts || e.perceive.city}</span>
        <Stamp e={e} />
      </div>
      <span className={e.voice ? "text-on-surface" : "text-on-surface/90"}>
        {e.world && (
          <span className={`mr-1.5 rounded-full border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide ${BEAT_STYLE[e.world.beat] ?? "border-outline text-on-surface-variant"}`}>
            {e.world.beat}
          </span>
        )}
        {e.voice ? e.voice.text : <PendingLine />}
        {e.voice && (
          <span className="ml-1.5 inline-flex items-center gap-0.5 align-middle font-mono text-[10px] text-on-surface-variant/70" title={`generated by ${e.voice.model}`}>
            <Icon name="psychology" className="!text-xs" />
            llm
          </span>
        )}
      </span>
    </li>
  );
}

/** A one-line read on what the director tends to do in a given mood. */
function moodIntent(mood: string): string {
  switch (mood) {
    case "romantic": return "drawing lovers and friends back together";
    case "dramatic": return "raising the stakes";
    case "mischievous": return "stirring up old rivalries";
    case "benevolent": return "sending help where it's needed";
    case "restless": return "scattering the cast to far horizons";
    case "playful": return "introducing new faces";
    case "melancholy": return "nudging letters between distant hearts";
    default: return "shaping the day's story";
  }
}

/** A detailed card for one character — where they are, how they feel, what drives them. */
function CharacterCard({
  s,
  m,
  tick,
  rels,
  onFocus,
  focused,
}: {
  s: State;
  m: BotMeta;
  tick?: Event;
  rels: string[];
  onFocus: () => void;
  focused: boolean;
}) {
  const line = tick?.voice?.text ?? null; // only a real, LLM-spoken line — never the template
  const intent = tick?.decide.intent;
  const dream = m.systemPrompt?.match(/Your dream is ([^.]+)\./)?.[1];
  return (
    <button
      onClick={onFocus}
      className={`flex flex-col gap-2 rounded-xl border p-3 text-left transition-colors ${focused ? "border-primary bg-primary/5" : "border-outline-variant/60 hover:border-primary/50"}`}
      style={{ borderLeftWidth: 3, borderLeftColor: m.color }}
    >
      <div className="flex items-center gap-2">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full" style={{ background: m.color, color: "#0b1326" }}>
          <Icon name={m.icon} className="!text-base" />
        </span>
        <span className="min-w-0">
          <span className="flex items-center gap-1 font-display font-semibold leading-tight">
            {m.name}
            {s.needsHelp && <Icon name="warning" className="!text-sm text-red-500" />}
          </span>
          <span className="block text-xs capitalize text-on-surface-variant">{m.archetype}</span>
        </span>
        <span className="ml-auto shrink-0 text-right text-xs text-on-surface-variant">
          <span className="flex items-center gap-1">
            <Icon name={MOOD_ICON[s.mood] ?? "mood"} className="!text-sm" /> {s.mood}
          </span>
        </span>
      </div>

      <div className="flex items-center gap-1.5 text-xs text-on-surface-variant">
        <Icon name="location_on" className="!text-sm" /> {whereLabel(s)}
        {intent && (
          <>
            <span className="text-on-surface-variant/50">·</span>
            <span>{intent}</span>
          </>
        )}
      </div>

      <div className="h-1.5 overflow-hidden rounded-full bg-surface-container">
        <div className="h-full rounded-full" style={{ width: `${s.energy}%`, background: m.color }} />
      </div>

      {s.quest && (
        <div className="flex items-start gap-1 text-xs text-violet-600">
          <Icon name="flag" className="!text-sm shrink-0" /> {s.quest.text}
        </div>
      )}

      {rels.length > 0 && (
        <div className="text-xs text-on-surface-variant/80">{rels.slice(0, 3).join(" · ")}</div>
      )}

      {dream && (
        <div className="flex items-start gap-1 text-xs italic text-on-surface-variant/70">
          <Icon name="auto_awesome" className="!text-sm shrink-0" /> dreams {dream}
        </div>
      )}

      {line && <div className="text-sm leading-snug text-on-surface/90">“{line}”</div>}
    </button>
  );
}

function Stat({ icon, label, value, cap = false }: { icon: string; label: string; value: string; cap?: boolean }) {
  return (
    <div className="flex h-full flex-col rounded-2xl glass-panel p-3">
      <div className="flex items-center gap-1 text-xs text-on-surface-variant">
        <Icon name={icon} className="!text-sm" /> {label}
      </div>
      <div className={`mt-0.5 font-display text-lg font-semibold tabular-nums ${cap ? "capitalize" : ""}`}>{value}</div>
    </div>
  );
}
