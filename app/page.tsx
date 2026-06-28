"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { themeFor } from "@/lib/theme";
import type { BotMarker, EncounterPin } from "./ElangoMap";

// Hydration-safe "are we on the client yet?" — false on the server and during the
// first client render (so SSR markup matches), then true. Lets us gate UI whose
// initial value comes from localStorage/matchMedia without a hydration mismatch.
const emptySubscribe = () => () => {};
function useMounted(): boolean {
  return useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
}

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

function Icon({ name, className = "", style }: { name: string; className?: string; style?: React.CSSProperties }) {
  return (
    <span aria-hidden style={style} className={`material-symbols-outlined ${className}`}>
      {name}
    </span>
  );
}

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

/** A calm, deterministic one-liner about where a character is right now — surfaced
 *  when the feed has gone quiet, so silence reads as peace rather than a frozen page
 *  (Phase 20). Built only from data already in the event; never a model call. */
function ambientLine(state: State | null, e: Event | null): string | null {
  const pod = e?.perceive.partOfDay;
  const head = pod ? pod[0].toUpperCase() + pod.slice(1) : "Somewhere";
  const weather = e?.perceive.weather;
  let where: string;
  if (state?.lifeState === "TRAVELING" && state.toCity && state.toCity !== state.city) {
    where = `on the way to ${state.toCity}`;
  } else {
    const city = state?.city ?? e?.perceive.city;
    if (!city) return null;
    where = `in ${city}`;
  }
  return `${head} ${where}${weather ? ` — ${weather}, and quiet.` : " — quiet for now."}`;
}

/** Whether an event carries a real, model-spoken line (a single voiced line or a
 *  two-voice exchange). The "watch" centre and the cold-load focus lead with these
 *  so the screen never opens on a canned template or a stalled "writing…" cue. */
function isRealMoment(e: Event): boolean {
  return (e.voice?.text?.trim().length ?? 0) > 0 || (e.voice?.lines?.length ?? 0) > 0;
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

/** A gentle, one-line recap of what your character did while you were gone — built
 *  client-side from the live buffer (Phase 19). Phase 21 voices it from the server
 *  diary. Returns null when there's nothing worth saying, so the card never nags. */
function buildDigest(events: Event[], botId: string, name: string, sinceMs: number): string | null {
  const evs = events.filter(
    (e) => new Date(e.ts).getTime() > sinceMs && (e.botId === botId || e.participants?.includes(botId)),
  );
  if (!evs.length) return null;
  const cities = [...new Set(evs.filter((e) => e.botId === botId).map((e) => e.perceive.city).filter(Boolean))];
  const encounters = evs.filter((e) => e.kind === "encounter").length;
  const messages = evs.filter((e) => e.kind === "message").length;
  const lines = evs.filter((e) => e.botId === botId && isRealMoment(e)).length;

  const parts: string[] = [];
  if (cities.length) parts.push(`made it to ${cities[cities.length - 1]}`);
  if (encounters) parts.push(`crossed paths with ${encounters === 1 ? "someone" : `${encounters} others`}`);
  if (messages) parts.push(`traded ${messages === 1 ? "a message" : `${messages} messages`}`);
  if (!parts.length && lines) parts.push("spent a quiet while, thinking out loud");
  if (!parts.length) return null;
  return `While you were away, ${name} ${parts.join(", ")}.`;
}

/** A gentle synthesized ambient bed — no audio assets, off by default (Phase 25). A
 *  soft low chord fades in when the viewer turns sound on; fades out when off. */
function useAmbientSound(enabled: boolean) {
  const ctxRef = useRef<AudioContext | null>(null);
  const padGainRef = useRef<GainNode | null>(null);
  useEffect(() => {
    const existing = ctxRef.current;
    if (!enabled) {
      if (existing && padGainRef.current) {
        padGainRef.current.gain.cancelScheduledValues(existing.currentTime);
        padGainRef.current.gain.linearRampToValueAtTime(0, existing.currentTime + 0.6);
      }
      return;
    }
    const Ctx = typeof window !== "undefined" ? window.AudioContext : undefined;
    if (!Ctx) return;
    const c = ctxRef.current ?? new Ctx();
    ctxRef.current = c;
    if (c.state === "suspended") void c.resume();
    if (!padGainRef.current) {
      const g = c.createGain();
      g.gain.value = 0;
      g.connect(c.destination);
      const lp = c.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 460;
      lp.Q.value = 0.6;
      lp.connect(g);
      for (const f of [110, 164.81, 220]) {
        // A2 · E3 · A3 — an open, restful chord
        const o = c.createOscillator();
        o.type = "sine";
        o.frequency.value = f;
        o.connect(lp);
        o.start();
      }
      const lfo = c.createOscillator(); // a very slow sway so the pad breathes
      lfo.frequency.value = 0.05;
      const lfoGain = c.createGain();
      lfoGain.gain.value = 90;
      lfo.connect(lfoGain);
      lfoGain.connect(lp.frequency);
      lfo.start();
      padGainRef.current = g;
    }
    const g = padGainRef.current;
    g.gain.cancelScheduledValues(c.currentTime);
    g.gain.linearRampToValueAtTime(0.04, c.currentTime + 1.4);
  }, [enabled]);
  return ctxRef;
}

/** A soft, brief bell when a real line lands — barely-there, never a notification ding. */
function playChime(ctx: AudioContext | null) {
  if (!ctx || ctx.state !== "running") return;
  const t = ctx.currentTime;
  const o = ctx.createOscillator();
  o.type = "sine";
  o.frequency.value = 880;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(0.05, t + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 1.6);
  o.connect(g);
  g.connect(ctx.destination);
  o.start(t);
  o.stop(t + 1.7);
}

export default function Home() {
  const [statesById, setStatesById] = useState<Record<string, State>>({});
  const [bots, setBots] = useState<BotMeta[]>([]);
  const [relationships, setRelationships] = useState<Rel[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [connected, setConnected] = useState(true);
  // the character you're watching — drives the Now line, vitals, digest & chat.
  const [watchId, setWatchId] = useState<string | null>(() =>
    typeof window !== "undefined" ? localStorage.getItem("elango_watch") : null,
  );
  // an optional feed filter (the unified campfire feed stays the default).
  const [onlyWatched, setOnlyWatched] = useState(false);
  const [view, setView] = useState<"watch" | "more">("watch");
  const [director, setDirector] = useState<{ mood: string } | null>(null);
  const [scenarios, setScenarios] = useState<Scenario[]>([]);

  const [onboardOpen, setOnboardOpen] = useState(
    () => typeof window !== "undefined" && !localStorage.getItem("elango_onboarded"),
  );
  const [digest, setDigest] = useState<string | null>(null);
  const digestDone = useRef(false);
  const [idle, setIdle] = useState(false);
  const [nowTs, setNowTs] = useState(0); // a slow clock so silence can surface an ambient line

  // calm mode: still all looping motion, regardless of the OS flag (Phase 25). Defaults
  // on when the OS already asks for reduced motion.
  const [calm, setCalm] = useState(() => {
    if (typeof window === "undefined") return false;
    const saved = localStorage.getItem("elango_calm");
    if (saved != null) return saved === "1";
    return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  });
  const [sound, setSound] = useState(() => typeof window !== "undefined" && localStorage.getItem("elango_sound") === "1");
  const audioCtx = useAmbientSound(sound);
  const lastChimeSeq = useRef(-1);
  const mounted = useMounted();
  // client-only display state — folded in only after mount so SSR markup matches
  const calmActive = mounted && calm;
  const soundActive = mounted && sound;

  const [handle, setHandle] = useState<string>(() =>
    typeof window !== "undefined" ? localStorage.getItem("elango_handle") || "" : "",
  );
  const [editingHandle, setEditingHandle] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);

  const [me, setMe] = useState<{ handle: string; bond: string; summary: string; follows?: string | null; nickname?: string | null } | null>(null);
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
    fetch("/api/me")
      .then((r) => r.json())
      .then((d) => {
        setMe(d.person);
        // if they've adopted a character on a prior visit, centre on them
        if (d.person?.follows && !localStorage.getItem("elango_watch")) setWatchId(d.person.follows);
      })
      .catch(() => {});
    // server-authoritative "while you were away" recap wins over the client buffer one
    fetch("/api/digest")
      .then((r) => r.json())
      .then((d) => {
        if (d?.digest) {
          setDigest(d.digest);
          digestDone.current = true;
        }
      })
      .catch(() => {});
    loadPoll();
    const id = setInterval(loadPoll, 4000);
    return () => clearInterval(id);
  }, []);

  // idle → let the world rest in your periphery: dim the chrome, keep the map calm.
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const arm = () => {
      t = setTimeout(() => setIdle(true), 60000);
    };
    const wake = () => {
      setIdle(false);
      clearTimeout(t);
      arm();
    };
    const evs: (keyof WindowEventMap)[] = ["pointermove", "pointerdown", "keydown", "scroll"];
    arm();
    evs.forEach((e) => window.addEventListener(e, wake, { passive: true }));
    return () => {
      clearTimeout(t);
      evs.forEach((e) => window.removeEventListener(e, wake));
    };
  }, []);

  useEffect(() => {
    const id = setInterval(() => setNowTs(Date.now()), 15000);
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
      // one-time gentle "while you were away" recap for a returning viewer — computed
      // in this callback (not synchronously in an effect) from the snapshot buffer.
      if (!digestDone.current) {
        digestDone.current = true;
        try {
          const evs: Event[] = d.events ?? [];
          const last = Number(localStorage.getItem("elango_last_seen") || 0);
          const watched =
            localStorage.getItem("elango_watch") ?? evs.filter(isRealMoment).at(-1)?.botId ?? null;
          if (last && watched && Date.now() - last > 5 * 60 * 1000) {
            const bm = (d.bots ?? []).find((b: BotMeta) => b.slug === watched);
            const name = bm?.name ?? (watched === "elango" ? "Elango" : watched);
            setDigest(buildDigest(evs, watched, name, last));
          }
        } catch {
          /* localStorage unavailable — skip the recap */
        }
        try {
          localStorage.setItem("elango_last_seen", String(Date.now()));
        } catch {
          /* ignore */
        }
      }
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
  const realMoments = useMemo(() => feed.filter(isRealMoment), [feed]);

  // a soft chime when a genuinely new line lands (only with sound on; not on first load)
  useEffect(() => {
    const top = realMoments[0]?.seq ?? -1;
    if (lastChimeSeq.current < 0) {
      lastChimeSeq.current = top;
      return;
    }
    if (top > lastChimeSeq.current) {
      lastChimeSeq.current = top;
      if (sound) playChime(audioCtx.current);
    }
  }, [realMoments, sound, audioCtx]);

  // who the UI centres on: your chosen character, else the freshest real moment, else
  // the first bot awake. This is what makes the cold load open on something alive.
  const cast = Object.values(statesById);
  const watch = watchId ?? realMoments[0]?.botId ?? cast[0]?.botId ?? "elango";
  const watchState = statesById[watch] ?? null;
  const watchName = meta(watch).name;

  // Theme follows the latest *tick* with a real time-of-day — message/scenario/
  // encounter events carry no partOfDay, so they must not drag the whole UI to night.
  const themeBeat = useMemo(() => feed.find((e) => e.perceive.partOfDay), [feed]);
  const theme = useMemo(
    () => themeFor(themeBeat?.perceive.partOfDay ?? "night", themeBeat?.perceive.weather ?? null),
    [themeBeat?.perceive.partOfDay, themeBeat?.perceive.weather],
  );

  const latestOf = (id: string) => feed.find((e) => e.botId === id && (e.act?.speedKmh != null || e.perceive.weather != null));
  // the focused character's most recent *real* line for the big "Now" panel
  const watchLine = realMoments.find((e) => e.botId === watch) ?? realMoments[0] ?? latest ?? null;
  const watchLatest = latestOf(watch) ?? watchLine ?? latest;
  // when nothing new has landed for a while, the world hasn't frozen — it's resting.
  const lastTs = latest ? new Date(latest.ts).getTime() : 0;
  const quiet = nowTs > 0 && lastTs > 0 && nowTs - lastTs > 75_000;
  const ambient = ambientLine(watchState, watchLatest ?? null);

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

  const visibleFeed = feed
    .filter(shown) // hide silent in-between ticks → the feed is all real, narrated moments
    .filter((e) => (onlyWatched ? e.botId === watch || e.participants?.includes(watch) : true));

  const relsOf = (id: string) =>
    relationships.filter((r) => r.a === id).map((r) => `${r.kind} of ${meta(r.b).name}`);

  function chooseWatch(id: string | null) {
    setWatchId(id);
    try {
      if (id) localStorage.setItem("elango_watch", id);
      else localStorage.removeItem("elango_watch");
    } catch {
      /* ignore */
    }
    // persist the adoption to the durable session so it follows you across reloads
    if (id) {
      fetch("/api/follow", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bot: id, handle }),
      }).catch(() => {});
    }
  }

  function dismissOnboard() {
    setOnboardOpen(false);
    localStorage.setItem("elango_onboarded", "1");
  }

  function toggleCalm() {
    setCalm((v) => {
      const next = !v;
      try {
        localStorage.setItem("elango_calm", next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  }

  function toggleSound() {
    setSound((v) => {
      const next = !v;
      try {
        localStorage.setItem("elango_sound", next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  }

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
        body: JSON.stringify({ text, handle, bot: watch }),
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
      body: JSON.stringify({ kind, handle, bot: watch }),
    }).catch(() => {});
  }

  const talkTo = watch;

  return (
    <main
      className={`mx-auto min-h-dvh max-w-5xl px-4 py-6 text-on-surface sm:px-6 sm:py-10${calmActive ? " calm" : ""}`}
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
          transition: calmActive ? "none" : "color 3s ease",
        } as React.CSSProperties
      }
    >
      <div aria-hidden className="fixed inset-0 -z-10" style={{ background: theme.background, transition: calmActive ? "none" : "background 3s ease" }} />

      {/* ── Header: just the world's name + its clock. Nothing to monitor. ── */}
      <header className="mb-6 flex items-center justify-between gap-3">
        <h1 className="flex flex-wrap items-baseline gap-x-3 font-display text-2xl font-extrabold tracking-tight sm:text-3xl">
          <span>
            Elango &amp; the cast <span className="font-normal text-on-surface-variant">· live</span>
          </span>
          {latest?.perceive.clock && (
            <span className="inline-flex items-center gap-1 font-mono text-sm font-medium" style={{ color: theme.accent }} title={`vibe: ${theme.mood}`}>
              <Icon name="schedule" className="!text-base" />
              {latest.perceive.clock}
            </span>
          )}
        </h1>
        <div className="flex shrink-0 items-center gap-1">
          {!connected && (
            <span className="mr-1 flex items-center gap-1.5 font-mono text-xs text-on-surface-variant">
              <Icon name="cloud_off" className="!text-sm" /> reconnecting…
            </span>
          )}
          <button
            onClick={toggleSound}
            aria-pressed={soundActive}
            aria-label={soundActive ? "Mute ambient sound" : "Play ambient sound"}
            title={soundActive ? "Mute ambient sound" : "Play ambient sound"}
            className={`grid h-9 w-9 place-items-center rounded-full border transition-colors ${soundActive ? "border-primary/50 text-primary" : "border-outline-variant/50 text-on-surface-variant hover:text-on-surface"}`}
          >
            <Icon name={soundActive ? "volume_up" : "volume_off"} className="!text-lg" />
          </button>
          <button
            onClick={toggleCalm}
            aria-pressed={calmActive}
            aria-label={calmActive ? "Turn off calm mode" : "Turn on calm mode (reduce motion)"}
            title={calmActive ? "Calm mode on — motion stilled" : "Calm mode — still all motion"}
            className={`grid h-9 w-9 place-items-center rounded-full border transition-colors ${calmActive ? "border-primary/50 text-primary" : "border-outline-variant/50 text-on-surface-variant hover:text-on-surface"}`}
          >
            <Icon name={calmActive ? "self_improvement" : "motion_photos_on"} className="!text-lg" />
          </button>
        </div>
      </header>

      {/* ── One-breath onboarding: what am I even looking at? ── */}
      {mounted && onboardOpen && (
        <div className="glass-panel mb-4 flex items-start gap-3 rounded-2xl px-4 py-3 text-sm">
          <Icon name="public" className="!text-lg shrink-0" style={{ color: theme.accent }} />
          <p className="text-on-surface-variant">
            These are <span className="text-on-surface">AI characters living real lives</span> across the world, in real time.
            Watch quietly, or say something to anyone.
          </p>
          <button onClick={dismissOnboard} aria-label="Dismiss" className="ml-auto shrink-0 rounded-full p-1 text-on-surface-variant hover:text-on-surface">
            <Icon name="close" className="!text-base" />
          </button>
        </div>
      )}

      {/* ── While you were away — the warm front door for a returning viewer ── */}
      {digest && (
        <div className="glass-panel mb-4 flex flex-wrap items-center gap-2 rounded-2xl border-primary/30 px-4 py-3 text-sm">
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full" style={{ background: meta(watch).color, color: "#0b1326" }}>
            <Icon name={meta(watch).icon} className="!text-base" />
          </span>
          <span className="text-on-surface">{digest}</span>
          {me && <span className="text-on-surface-variant">Good to see you back, {me.handle}.</span>}
          <button onClick={() => setDigest(null)} aria-label="Dismiss" className="ml-auto shrink-0 rounded-full p-1 text-on-surface-variant hover:text-on-surface">
            <Icon name="close" className="!text-base" />
          </button>
        </div>
      )}

      {/* ── A character could use a hand — warm, optional, never an alarm ── */}
      {watchState?.needsHelp && (
        <div className="glass-panel mb-4 flex flex-wrap items-center gap-3 rounded-2xl px-4 py-3 text-sm">
          <span className="flex items-center gap-1.5 font-medium" style={{ color: theme.secondary }}>
            <Icon name="volunteer_activism" className="!text-lg" /> {watchName} could use a hand
          </span>
          <span className="text-on-surface-variant">{watchState.peril}</span>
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

      {/* ── The hero: a living map of the cast across the world ── */}
      <section className="glass-panel overflow-hidden rounded-3xl p-2.5">
        <div role="region" aria-label="Live map of the cast across the world" className="relative h-[340px] w-full overflow-hidden rounded-2xl ring-1 ring-inset ring-primary/15 sm:h-[440px] lg:h-[540px]">
          <ElangoMap bots={mapBots} encounters={encounters} focusBotId={watch} accent={theme.primary} dark={theme.mapDark} reduceMotion={calmActive} onSelectBot={chooseWatch} />
          <div aria-hidden className="pointer-events-none absolute inset-0 z-[450] rounded-2xl" style={{ boxShadow: `inset 0 0 70px 12px ${theme.vignette}` }} />
        </div>
      </section>

      {/* ── Now: the character you're watching, their latest real line, large & calm ── */}
      <section className="mt-4">
        <div className="mb-2 flex items-center gap-1.5 font-mono text-xs uppercase tracking-widest text-on-surface-variant">
          <Icon name="record_voice_over" className="!text-sm" style={{ color: theme.accent }} /> Now
        </div>
        <p className="flex items-start gap-3 font-display text-xl leading-relaxed sm:text-2xl">
          <span className="mt-1.5 h-3 w-3 shrink-0 rounded-full" style={{ background: meta(watchLine?.botId ?? watch).color }} />
          <span>{watchLine ? lineOf(watchLine) : "The world is waking up…"}</span>
        </p>
        {watchState && (
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-on-surface-variant">
            <span className="font-medium text-on-surface">{watchName}</span>
            <span className="inline-flex items-center gap-1"><Icon name="location_on" className="!text-sm" /> {whereLabel(watchState)}</span>
            <span className="inline-flex items-center gap-1"><Icon name={MOOD_ICON[watchState.mood] ?? "mood"} className="!text-sm" /> {watchState.mood}</span>
            <span className="inline-flex items-center gap-1">
              <Icon name="bolt" className="!text-sm" style={{ color: theme.secondary }} />
              <span className="h-1.5 w-16 overflow-hidden rounded-full bg-surface-container align-middle">
                <span className="block h-full rounded-full" style={{ width: `${watchState.energy}%`, background: theme.secondary }} />
              </span>
            </span>
            {watchLatest?.perceive.weather && (
              <span className="inline-flex items-center gap-1">
                <Icon name="device_thermostat" className="!text-sm" /> {watchLatest.perceive.weather}
                {watchLatest.perceive.tempC != null ? `, ${Math.round(watchLatest.perceive.tempC)}°C` : ""}
              </span>
            )}
          </div>
        )}
        {watchState?.quest && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-sm" style={{ color: theme.accent }}>
            <Icon name="flag" className="!text-base" />
            <span>{watchState.quest.text}</span>
            <span className="text-on-surface-variant">(→ {watchState.quest.targetCity})</span>
          </div>
        )}
        {quiet && ambient && (
          <p className="mt-2 flex items-center gap-1.5 text-sm italic text-on-surface-variant/80">
            <Icon name="spa" className="!text-sm" /> {ambient}
          </p>
        )}
        {watchState && (
          <Link
            href={`/chronicle/${watch}`}
            className="mt-3 inline-flex items-center gap-1 text-sm text-on-surface-variant transition-colors hover:text-primary"
          >
            <Icon name="auto_stories" className="!text-sm" /> read {watchName}&apos;s story
          </Link>
        )}
      </section>

      {/* everything below the hero gently recedes when you stop interacting */}
      <div style={{ opacity: idle ? 0.45 : 1, transition: "opacity 1.4s ease" }}>
        {/* ── A quiet strip to choose who you're watching ── */}
        {cast.length > 1 && (
          <section className="no-scrollbar mt-5 flex gap-2 overflow-x-auto pb-1">
            {cast.map((s) => {
              const m = meta(s.botId);
              const active = watch === s.botId;
              return (
                <button
                  key={s.botId}
                  onClick={() => chooseWatch(s.botId)}
                  aria-pressed={active}
                  aria-label={`Watch ${m.name}, in ${whereLabel(s)}, feeling ${s.mood}`}
                  title={`${m.name} · ${whereLabel(s)} · ${s.mood}`}
                  className={`flex shrink-0 items-center gap-2 rounded-full border py-1.5 pl-1.5 pr-3 text-sm transition-colors ${active ? "border-primary bg-primary/10" : "border-outline-variant/50 hover:border-primary/50"}`}
                >
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full" style={{ background: m.color, color: "#0b1326" }}>
                    <Icon name={m.icon} className="!text-base" />
                  </span>
                  <span className="font-medium">{m.name}</span>
                  {s.needsHelp && <Icon name="volunteer_activism" className="!text-sm" style={{ color: theme.secondary }} />}
                </button>
              );
            })}
          </section>
        )}

        {/* ── World feed + a quiet way to talk ── */}
        <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-3 lg:items-start">
          <section className="rounded-2xl glass-panel p-4 lg:col-span-2">
            <h2 className="mb-3 flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-widest text-on-surface-variant">
              <Icon name="public" className="!text-sm" /> World feed
              <button
                onClick={() => setOnlyWatched((v) => !v)}
                className={`ml-auto rounded-full px-2 py-0.5 text-[10px] normal-case tracking-normal transition-colors ${onlyWatched ? "bg-primary/15 text-primary" : "text-on-surface-variant hover:text-on-surface"}`}
              >
                {onlyWatched ? `only ${watchName} ✕` : `only ${watchName}`}
              </button>
            </h2>
            <ul role="log" aria-live="polite" aria-relevant="additions" aria-label="World feed" className="no-scrollbar max-h-[560px] space-y-2 overflow-y-auto pr-1">
              {visibleFeed.map((e) => (
                <FeedRow key={e.seq} e={e} meta={meta} />
              ))}
              {!visibleFeed.length && <li className="px-2 py-6 text-center text-sm italic text-on-surface-variant">The world is quiet for a moment…</li>}
            </ul>
          </section>

          <section className="rounded-2xl glass-panel p-4 lg:col-span-1">
            <div className="mb-2 flex items-center gap-1.5 font-mono text-xs uppercase tracking-widest text-on-surface-variant">
              <Icon name="forum" className="!text-sm" style={{ color: theme.accent }} /> Talk to {meta(talkTo).name}
            </div>
            <form onSubmit={send} className="space-y-2">
              <div className="flex items-center gap-2 text-xs text-on-surface-variant">
                {!mounted || editingHandle || !handle ? (
                  <input
                    value={mounted ? handle : ""}
                    onChange={(e) => setHandle(e.target.value)}
                    onBlur={() => setEditingHandle(false)}
                    placeholder="your name"
                    aria-label="Your name"
                    autoComplete="nickname"
                    className="w-32 rounded-full border border-outline-variant bg-surface-container px-3 py-1.5 text-sm text-on-surface placeholder:text-on-surface-variant/60 focus:border-primary focus:outline-none"
                  />
                ) : (
                  <button type="button" onClick={() => setEditingHandle(true)} className="inline-flex items-center gap-1 hover:text-on-surface">
                    as <span className="font-medium text-on-surface">{handle}</span> <Icon name="edit" className="!text-xs" />
                  </button>
                )}
              </div>
              <div className="flex gap-2">
                <input
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={`say something to ${meta(talkTo).name}…`}
                  aria-label="Message"
                  className="min-w-0 flex-1 rounded-full border border-outline-variant bg-surface-container px-4 py-2.5 text-sm text-on-surface placeholder:text-on-surface-variant/60 focus:border-primary focus:outline-none"
                />
                <button type="submit" disabled={sending || !draft.trim()} className="flex items-center justify-center gap-1 rounded-full bg-primary px-5 py-2.5 text-sm font-semibold text-on-primary transition-transform active:scale-95 disabled:opacity-40">
                  {sending ? <Icon name="more_horiz" /> : <Icon name="send" className="!text-base" />}
                </button>
              </div>
            </form>
          </section>
        </div>

        {/* ── Everything else lives behind one quiet door ── */}
        <div className="mt-6 flex justify-center">
          <button
            onClick={() => setView((v) => (v === "more" ? "watch" : "more"))}
            aria-expanded={view === "more"}
            className="inline-flex items-center gap-1.5 rounded-full border border-outline-variant/60 px-4 py-2 text-sm text-on-surface-variant transition-colors hover:border-primary/50 hover:text-on-surface"
          >
            <Icon name={view === "more" ? "expand_less" : "expand_more"} className="!text-base" />
            {view === "more" ? "Less" : "More — the whole cast, votes & the director"}
          </button>
        </div>

        {view === "more" && (
          <div className="mt-4 space-y-4">
            {/* viewer-steered route poll (demoted from the default view) */}
            {poll && poll.candidates.length > 0 && (
              <section className="rounded-2xl glass-panel border-primary/30 p-4">
                <div className="mb-3 flex flex-wrap items-center gap-1.5 text-sm font-medium text-primary">
                  <Icon name="how_to_vote" className="!text-lg" /> Where to after {poll.forCity}?
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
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

            {/* the whole cast in detail */}
            <section className="rounded-2xl glass-panel p-4">
              <h2 className="mb-3 flex items-center gap-1.5 font-mono text-xs font-semibold uppercase tracking-widest text-on-surface-variant">
                <Icon name="groups" className="!text-sm" /> The cast
              </h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {cast.map((s) => (
                  <div key={s.botId} className="flex flex-col gap-1">
                    <CharacterCard
                      s={s}
                      m={meta(s.botId)}
                      tick={
                        feed.find((e) => e.botId === s.botId && e.kind === "tick" && !!e.voice) ??
                        feed.find((e) => e.botId === s.botId && e.kind === "tick")
                      }
                      rels={relsOf(s.botId)}
                      onFocus={() => chooseWatch(s.botId)}
                      focused={watch === s.botId}
                    />
                    <Link
                      href={`/chronicle/${s.botId}`}
                      className="self-end text-[11px] text-on-surface-variant transition-colors hover:text-primary"
                    >
                      read their story →
                    </Link>
                  </div>
                ))}
                {!cast.length && <p className="text-sm italic text-on-surface-variant">The world is waking up…</p>}
              </div>
            </section>

            {/* the director, quietly noted (not a control panel) */}
            <section className="rounded-2xl glass-panel p-4">
              <h2 className="flex flex-wrap items-center gap-2 font-mono text-xs font-semibold uppercase tracking-widest text-on-surface-variant">
                <Icon name="theaters" className="!text-sm text-amber-500" /> The director
                <span className="font-normal normal-case text-on-surface-variant/70">
                  {director ? `the world feels ${director.mood} today — ${moodIntent(director.mood)}` : "watching the world…"}
                </span>
              </h2>
              {scenarios.length > 0 && (
                <ul className="mt-3 space-y-1.5">
                  {scenarios.map((sc) => (
                    <li key={sc.key} className="flex flex-wrap items-center gap-1.5 rounded-xl border-l-4 border-amber-400/60 bg-amber-400/10 px-3 py-1.5 text-sm">
                      <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-amber-600">{sc.kind}</span>
                      <span className="text-on-surface">{sc.title}</span>
                      {sc.participants.map((p) => (
                        <Chip key={p} m={meta(p)} />
                      ))}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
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
          ↳ {e.voice ? e.voice.text : <PendingLine />}
        </div>
      </li>
    );
  }

  // Normal tick / beat — the character's real line, plainly. No badges, no provenance.
  return (
    <li className="rounded-xl border border-outline-variant/60 bg-surface-container/40 px-3 py-2 text-sm" style={{ borderLeft: `3px solid ${m.color}` }}>
      <div className="mb-0.5 flex items-center gap-2 font-mono text-[10px] uppercase tracking-wide text-on-surface-variant">
        <Chip m={m} />
        <span className="text-on-surface-variant/60">·</span>
        <span className="truncate">{e.perceive.whereabouts || e.perceive.city}</span>
        <Stamp e={e} />
      </div>
      <span className={e.voice ? "text-on-surface" : "text-on-surface/90"}>
        {e.voice ? e.voice.text : <PendingLine />}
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
            {s.needsHelp && <Icon name="volunteer_activism" className="!text-sm" style={{ color: "var(--color-secondary)" }} />}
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
