"use client";

import { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { themeFor } from "@/lib/theme";

// Leaflet touches `window`, so load the map client-side only.
const ElangoMap = dynamic(() => import("./ElangoMap"), {
  ssr: false,
  loading: () => <div className="h-[320px] w-full animate-pulse rounded-lg bg-neutral-900" />,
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

const BEAT_STYLE: Record<string, string> = {
  reaction: "border-rose-700 text-rose-300",
  mood: "border-amber-700 text-amber-300",
  detour: "border-sky-700 text-sky-300",
  quest: "border-violet-700 text-violet-300",
  stakes: "border-red-600 text-red-300",
};

/** The line we show: the LLM voice once it lands, the instant template until then. */
function lineOf(e: Event): string {
  return e.voice?.text || e.act.storyTemplate;
}

const MOOD_EMOJI: Record<string, string> = {
  content: "🙂",
  delighted: "😄",
  weary: "😮‍💨",
  sleepy: "😴",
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
    <main className="mx-auto min-h-screen max-w-5xl px-5 py-8 text-neutral-100">
      {/* full-bleed sky that turns with IST time + weather */}
      <div
        aria-hidden
        className="fixed inset-0 -z-10"
        style={{ background: theme.background, transition: "background 1.5s ease" }}
      />
      <header className="mb-6 flex items-baseline justify-between">
        <h1 className="text-3xl font-bold tracking-tight">
          Elango <span className="text-neutral-500">· live</span>
          {latest?.perceive.clock && (
            <span
              className="ml-3 align-middle text-sm font-normal"
              style={{ color: theme.accent }}
              title={`vibe: ${theme.mood}`}
            >
              🕒 {latest.perceive.clock}
            </span>
          )}
        </h1>
        <span
          className={`flex items-center gap-2 text-xs ${connected ? "text-emerald-400" : "text-neutral-500"}`}
        >
          <span
            className={`h-2 w-2 rounded-full ${connected ? "bg-emerald-400" : "bg-neutral-600"}`}
          />
          {connected ? "connected" : "offline"}
        </span>
      </header>

      {state?.needsHelp && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-red-600 bg-red-950/40 px-4 py-3 text-sm">
          <span className="font-semibold text-red-300">⚠ Elango needs help!</span>
          <span className="text-red-200/80">{state.peril}</span>
          <div className="ml-auto flex gap-2">
            <button onClick={() => support("coffee")} className="rounded bg-amber-600 px-3 py-1 text-xs font-medium text-white">
              ☕ Coffee
            </button>
            <button onClick={() => support("bus")} className="rounded bg-sky-600 px-3 py-1 text-xs font-medium text-white">
              🚌 Bus
            </button>
          </div>
        </div>
      )}

      {poll && poll.candidates.length > 0 && (
        <div className="mb-4 rounded-lg border border-sky-900/60 bg-sky-950/30 p-3">
          <div className="mb-2 text-sm font-medium text-sky-200">
            🗳 Where should Elango head after {poll.forCity}? <span className="text-sky-400/70">— you decide</span>
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            {poll.candidates.map((c) => (
              <button
                key={c.city}
                onClick={() => vote(c.city)}
                className="rounded-lg border border-neutral-800 bg-neutral-900/60 p-3 text-left hover:border-sky-600"
              >
                <div className="flex items-baseline justify-between">
                  <span className="font-medium text-neutral-100">{c.city}</span>
                  <span className="text-xs text-sky-300">{c.votes} ▲</span>
                </div>
                <p className="mt-1 text-xs leading-snug text-neutral-400">{c.pitch}</p>
                <span className="mt-1 block text-[10px] text-neutral-600">
                  {c.source === "llm" ? "🧠 model" : "📝 note"}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {state?.quest && (
        <div className="mb-4 rounded-lg border border-violet-800/60 bg-violet-950/30 px-4 py-2 text-sm text-violet-200">
          🎯 <span className="font-medium">Quest:</span> {state.quest.text}
          <span className="ml-2 text-violet-400/70">
            (→ {state.quest.targetCity}, by tick {state.quest.deadlineTick})
          </span>
        </div>
      )}

      {me && (
        <div className="mb-4 rounded-lg border border-emerald-900/60 bg-emerald-950/30 px-4 py-2 text-sm text-emerald-200">
          Welcome back, <span className="font-medium">{me.handle}</span>{" "}
          <span className="text-emerald-400/80">({me.bond})</span>
          {me.summary && <span className="text-emerald-300/70"> — {me.summary}</span>}
        </div>
      )}

      <div className="grid gap-5 md:grid-cols-[1fr_320px]">
        {/* map + current line */}
        <section className="rounded-xl border border-neutral-800 bg-neutral-900/60 p-4">
          <ElangoMap pos={state ? { lat: state.lat, lon: state.lon, city: state.city } : null} />
          {latest && (
            <p className="mt-4 text-lg leading-relaxed">
              <span className="mr-2">{MOOD_EMOJI[latest.decide.mood] ?? "•"}</span>
              {lineOf(latest)}
              {latest.voice && (
                <span className="ml-2 align-middle text-xs text-emerald-400/80">🗣 voice</span>
              )}
              {!latest.voice && latest.decide.route?.includes("voice") && (
                <span className="ml-2 align-middle text-xs text-neutral-500">🗣 …</span>
              )}
            </p>
          )}
        </section>

        {/* stats */}
        <section className="space-y-3">
          {(photo || postcard) && (
            <div className="overflow-hidden rounded-lg border border-neutral-800 bg-neutral-900/60">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={photo?.url ?? postcard!.dataUri}
                alt={photo ? state?.city : postcard!.caption}
                className="max-h-56 w-full object-cover"
              />
              <div className="px-3 py-1.5 text-xs text-neutral-400">
                {photo ? `📷 ${photo.credit}` : `📮 ${postcard!.caption}`}
                {lastEyes && <span className="block text-neutral-500 italic">👁 {lastEyes.observation}</span>}
              </div>
            </div>
          )}
          <Stat label="Where" value={state?.city ?? "—"} />
          <Stat
            label="Mood"
            value={`${MOOD_EMOJI[state?.mood ?? ""] ?? ""} ${state?.mood ?? "—"}`}
          />
          <div className="rounded-lg border border-neutral-800 bg-neutral-900/60 p-3">
            <div className="mb-1 flex justify-between text-xs text-neutral-400">
              <span>Energy</span>
              <span>{state ? Math.round(state.energy) : 0}%</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-neutral-800">
              <div
                className="h-full rounded-full bg-emerald-500 transition-all"
                style={{ width: `${state?.energy ?? 0}%` }}
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Stat
              label="Weather"
              value={
                latest?.perceive.weather
                  ? `${latest.perceive.weather}${latest.perceive.tempC != null ? `, ${Math.round(latest.perceive.tempC)}°C` : ""}`
                  : "—"
              }
            />
            <Stat label="Moon" value={latest?.perceive.moon ?? "—"} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Stat
              label="Speed"
              value={latest?.act.speedKmh != null ? `${latest.act.speedKmh} km/h` : "—"}
            />
            <Stat
              label="Traffic"
              value={
                latest?.act.traffic
                  ? `${latest.act.traffic}${latest.act.etaMin ? ` · ETA ${latest.act.etaMin}m` : ""}`
                  : "—"
              }
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Stat label="Distance" value={`${state ? Math.round(state.totalKm) : 0} km`} />
            <Stat label="Ticks" value={`${state?.tickCount ?? 0}`} />
          </div>
        </section>
      </div>

      {/* chat */}
      <form onSubmit={send} className="mt-6 flex gap-2">
        <input
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
          placeholder="your name"
          className="w-32 rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-600 focus:border-emerald-600 focus:outline-none"
        />
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="say something to Elango…"
          className="flex-1 rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-600 focus:border-emerald-600 focus:outline-none"
        />
        <button
          type="submit"
          disabled={sending || !draft.trim()}
          className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
        >
          {sending ? "…" : "Send"}
        </button>
      </form>

      <div className="mt-2 flex items-center gap-2 text-xs text-neutral-400">
        <span>Support Elango:</span>
        <button onClick={() => support("coffee")} className="rounded border border-neutral-700 px-2 py-1 hover:border-amber-600">
          ☕ Coffee
        </button>
        <button onClick={() => support("bus")} className="rounded border border-neutral-700 px-2 py-1 hover:border-sky-600">
          🚌 Bus
        </button>
        <span className="text-neutral-600">· steer his route with the vote above 🗳</span>
      </div>

      {/* feed */}
      <section className="mt-6">
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-widest text-neutral-500">
          Story feed
        </h2>
        <ul className="space-y-1.5">
          {feed.map((e) =>
            e.perceive.chat ? (
              <li
                key={e.seq}
                className="rounded-lg border border-indigo-900/60 bg-indigo-950/30 px-3 py-2 text-sm"
              >
                <div className="text-indigo-300">
                  💬 <span className="font-medium">{e.perceive.chat.handle}</span>:{" "}
                  {e.perceive.chat.message}
                </div>
                <div className={`mt-1 ${e.voice ? "text-emerald-100" : "text-neutral-400 italic"}`}>
                  ↳ {lineOf(e)}
                  {!e.voice && <span className="ml-1 text-neutral-500">🗣 …</span>}
                </div>
                {e.perceive.memory && e.perceive.memory.length > 0 && (
                  <div className="mt-1 text-xs text-amber-300/70">
                    🧠 {e.perceive.memory.join(" · ")}
                  </div>
                )}
              </li>
            ) : (
              <li
                key={e.seq}
                className="flex gap-3 rounded-lg border border-neutral-800/60 bg-neutral-900/40 px-3 py-2 text-sm"
              >
                <span className="w-16 shrink-0 text-neutral-500">{e.perceive.partOfDay}</span>
                <span className="w-28 shrink-0 text-neutral-400">{e.perceive.city}</span>
                <span className={`flex-1 ${e.voice ? "text-emerald-100" : "text-neutral-200"}`}>
                  {e.world && (
                    <span
                      className={`mr-2 rounded border px-1.5 py-0.5 text-[10px] uppercase tracking-wide ${BEAT_STYLE[e.world.beat] ?? "border-neutral-700 text-neutral-400"}`}
                    >
                      {e.world.beat}
                    </span>
                  )}
                  {lineOf(e)}
                  <span
                    className="ml-1.5 text-[10px] text-neutral-600"
                    title={e.voice ? `generated by ${e.voice.model}` : "instant template (no LLM)"}
                  >
                    {e.voice ? `🧠 ${e.voice.model}` : "⚙ template"}
                  </span>
                </span>
              </li>
            ),
          )}
        </ul>
      </section>

      {diary.length > 0 && (
        <section className="mt-6">
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-widest text-neutral-500">
            Diary
          </h2>
          <ul className="space-y-2">
            {diary.map((d) => (
              <li
                key={d.id}
                className="rounded-lg border border-amber-900/50 bg-amber-950/20 px-3 py-2 text-sm text-amber-100/90"
              >
                <span className="mr-2 text-xs text-amber-400/70">{d.day}</span>
                {d.text}
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-neutral-800 bg-neutral-900/60 p-3">
      <div className="text-xs text-neutral-400">{label}</div>
      <div className="text-lg font-medium">{value}</div>
    </div>
  );
}
