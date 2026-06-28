# Elango — Implementation Plan

A living AI character that travels Tamil Nadu, streamed live, that viewers watch and
interact with. Built from three specs:

- **01 Nervous System** — `perceive → decide → act → narrate → remember`, tiered model routing.
- **02 Memory & Relationships** — working / episodic / semantic / relationship memory + nightly sleep pass.
- **03 Emergent Events** — real-world signals scored & paced into story beats.

## Hard constraint: local Ollama on CPU

Stack is **Next.js + Postgres**. Everything must run on CPU-only Ollama. This is not a
limitation to fight — it maps onto the specs' own rule that *degradation is personality*:

| Tier   | Spec intent                | CPU reality                                                        |
|--------|----------------------------|--------------------------------------------------------------------|
| Hot    | <200ms, always             | Deterministic **templates** + rule-based Director. No LLM. ✅       |
| Warm   | Voice / TTS, streamed      | Small Ollama model (`llama3.2:3b`), **streamed**. TTS optional.    |
| Cold   | Eyes (VLM), Hands (image)  | Pluggable interface; **attempt small CPU models** (`moondream`, tiny image) + SVG/map fallback. |
| Cold++ | Dreams (video)             | Skipped on CPU (milestone stub).                                  |

Embeddings: `nomic-embed-text` + **pgvector**. Future GPU box upgrades cold organs with no loop change.

### Decided
- **Voice model**: `llama3.2:3b` voices every character. (Phase 17: `qwen3:4b` added as a separate
  *decision* brain for human-like life choices; the earlier `qwen2.5:7b` A/B was dropped.)
- **Cold organs**: a pluggable interface with SVG/map fallback (Phase 9). The `moondream` VLM was
  attempted for Eyes but removed as unused on CPU; the organ stays off and degrades gracefully.

## Environment (verified)
16 cores · 30 GB RAM · Ollama 0.30.9 (:11434) · Postgres 16 · Node 24 · Docker.

## Architecture decisions
- **App**: Next.js (App Router, TypeScript). Reads state from Postgres, streams to UI via SSE.
- **Brain**: a standalone **Node worker** process running the always-on tick loop (Next.js serverless
  routes are the wrong home for a persistent ticker). Worker + web share db/ollama libs.
- **DB**: Postgres + pgvector via Docker compose. Migrations via Drizzle.
- **Journey**: predefined route of real Tamil Nadu waypoints (lat/lon + city). Real weather/sky from
  current coords; festivals from a dated almanac JSON; place facts from Wikipedia/Overpass.
- **One event**: append-only `tick_event`; hot fields written sync, organs append async.

## Workflow per step
- Each phase = one branch `phase-NN-slug`, merged to `main` only after its E2E acceptance passes.
- **Every phase's E2E suite re-runs all prior phases' tests** (regression). A growing suite:
  API/integration tests + Playwright UI + a deterministic "time machine" to fast-forward ticks.
- Each phase is independently demoable.

---

## Phase 0 — Foundation & infra ✅
Next.js+TS app, Postgres+pgvector (Docker compose), Drizzle wired, Ollama client lib, env config,
`/api/health`. Models pulled: `llama3.2:3b`, `nomic-embed-text`, `qwen3:4b` (decision brain, Phase 17).
**E2E:** `/api/health` returns `{ok:true}` with DB+pgvector+Ollama+required models — **passing**.

## Phase 1 — Core loop (hot tier only — the liveness illusion) ✅
`tick_event` append-only table + singleton `world_state`. Standalone **worker** (`worker/index.ts`)
runs `perceive→decide→act` with **templates only** (no LLM), on an accelerated in-world clock.
Real Tamil Nadu waypoint route (`lib/journey`), energy decay, night rest. Live UI dashboard with
SVG route map + SSE story feed (`/api/stream`, `/api/state`).
**E2E:** worker burst → 24 events, **maxHot≈0ms** (<200ms budget), 342km, 7 cities, dashboard
renders — **passing**. (Harness now kills the dev-server process group on teardown.)

## Phase 2 — Perceive (real signals) ✅
Real Open-Meteo weather by current coords (`lib/perceive/weather.ts`, cached + time-bounded, graceful
null), computed moon phase (`lib/perceive/sky.ts`). Senses threaded into the pure tick → `perceive`
gains `weather`/`tempC`/`moon`; heat flips mood to weary; notable weather adds a grounded aside.
`MOCK_WEATHER` env makes it deterministic for tests. Dashboard shows weather + moon.
**E2E:** senses fold into perceive, aside spoken — **passing**. Live Open-Meteo verified.

## Phase 3 — Warm tier: Voice (Ollama, streamed) ✅
Director sets `decide.route=["voice"]` on arrivals + mood shifts. Worker fans out the Voice organ
(`lib/organs/voice.ts`) asynchronously, off the hot timer; Ollama (`llama3.2:3b`) streams, the cleaned
line attaches to the event via `amended_at`; SSE pushes amendments back to already-emitted events.
Timeout/Ollama-down → null, template stands. `VOICE_LIMIT` caps calls.
**E2E:** voice attaches late (~6s) keeping the hot template; Ollama-down keeps the loop ticking with
0 voice — **passing**.

## Phase 4 — Viewer chat + identity ✅
Durable anonymous session via httpOnly cookie (`lib/identity.ts`); handle per message. `POST /api/chat`
returns an instant hot warmup, then `after()` generates the real reply (`replyToChat`) and attaches it
as a voice organ result — so it broadcasts to every viewer through the shared SSE feed. Chat events
(`kind="chat"`) record the viewer message + session. Dashboard has a chat box; chat events render
distinctly. `GET /api/session` bootstraps the cookie.
**E2E:** warmup + session cookie + late reply on the shared feed — **passing**.

## Phase 5 — Memory: episodic + semantic recall ✅
`semantic_fact` table with `vector(768)` + HNSW cosine index (migration 0002). `lib/memory`: `embed`
(nomic-embed-text), `rememberFact` (deduped), `recall` (embed → nearest-by-cosine → rank by
similarity×salience×recency). Worker distils a place fact on each arrival. Chat route recalls facts
and injects them into `perceive.memory` + the reply prompt. Dashboard shows 🧠 recalled facts.
**E2E:** competing facts seeded; a morning-drink question ranks "filter coffee" first — **passing**.

## Phase 6 — Memory: relationships + sleep pass ✅
`person` table (bond/deeds/summary, keyed by session) + `diary` table (migration 0003). `lib/people`:
`recordChat` (upsert + bond + returning flag), `computeBond`, `decayBonds`. Chat route records the
person and personalizes the reply (bond + summary + "missed you"). Sleep pass (`lib/brain/sleep.ts` +
`scripts/sleep.mts`, also worker-triggered at in-world midnight via `SLEEP_IN_WORKER`): diary from the
day's episodes, refresh active summaries, decay quiet bonds. `lib/organs/scribe.ts` does the writing.
`/api/diary` + `/api/me`; dashboard greets returnees and shows the diary.
**E2E:** profile builds (3 chats → friend), sleep writes a diary + refreshes summaries, returning
viewer flagged — **passing**.

## Phase 7 — Emergent events engine ✅
`lib/events`: signal sources (weather, festival almanac, landmark), `storyScore =
relevance×novelty×salience×shareability`, a threshold that **rises after each beat and relaxes during
calm**, novelty from a recent-beat history — Director picks **≤1** `WorldEvent`/tick. Beats fold into
the pure tick: mood beats override mood for N ticks; quests set a deadline arc completed on arrival;
reactions/detours narrate; stakes set `needsHelp` (Phase 8 consumes). Persisted in `tick_event.world`
+ pacing/quest in `world_state` (migration 0004). `MOCK_SIGNAL` forces a beat for tests. Dashboard
shows the active quest + per-beat badges.
**E2E:** constant signal fires only ~4/16 ticks (paced), mood overrides, festival→quest to Madurai,
hot stays 0ms — **passing**.

## Phase 8 — Support loop, stakes, budget guard & degradation ✅
`POST /api/support` (coffee/bus/cheer) → atomic pending deltas (`addPending`) + `recordDeed` (one
funded gift → patron). Worker folds pending support each tick: coffee/cheer restore energy, a bus adds
free km; `commitTick` **decrements** consumed pending atomically so a mid-tick gift isn't clobbered
(migration 0005). STAKES: `runTick` raises `needsHelp`+`peril` at low energy (or a stakes beat) → mood
"desperate", help route → dashboard rescue banner with Coffee/Bus buttons. Budget guard
(`lib/brain/budget.ts`): voice fires only when `spend ≥ minEmotion` AND the rolling hourly cap has room
(`BUDGET_HOURLY`/`BUDGET_MIN_EMOTION`).

**Degradation matrix** (degradation = personality): Ollama down/timeout → template line stands (loop
keeps ticking, 0 voice — verified Phase 3); over budget → no voice, template stands; low energy + no
help → "desperate"/terse but still responsive; a bus ride advances even while resting.
**E2E:** peril → rescue banner → coffee folds → peril clears + patron credited; budget cap 1 → only
1 of N beats earns voice — **passing**.

## Phase 14 — Real IST clock + adaptive theme ✅
The clock now follows **real Indian Standard Time** (`lib/time.ts` `istWallClock`/`istLabel`,
`Asia/Kolkata`) — he walks by day and rests at night, IST; the header shows e.g. "Fri 27 Jun · 14:30 IST".
Pace decoupled from the clock (`WORLD_MIN_PER_TICK` is now just a travel knob; `MOCK_HOUR` forces an hour
for tests). The dashboard **theme adapts to time + weather** (`lib/theme.ts` `themeFor`): a full-bleed
gradient by part-of-day, recoloured for rain/storm/fog/overcast, with a time-tinted accent and a 1.5s
transition. Worker drives the loop on `istWallClock()`; sleep pass runs at real IST midnight.
**E2E:** uses `MOCK_HOUR` for deterministic day/night; clock label ends "… IST". Unit-tested: IST parsing,
theme palettes by time+weather.

## Phase 13 — Sense of time, traffic-aware pace, content provenance ✅
Pace is now **clock + traffic driven**, not a flat 18 km/tick: `getLeg` captures OSRM free-flow
`durationSec` (migration 0009, straight-line estimate at 45 km/h), `lib/journey/traffic.ts` gives a
keyless **rush-hour factor** (heavy at 8–10 & 17–20, clear at night), and `runTick` computes
`km = in-world minutes × road speed ÷ traffic`. Surfaces `speedKmh`, `traffic`, `etaMin` (in `act`)
and an in-world **clock** label (in `perceive`). **Content provenance**: every generated line is tagged
(`Voice.source="llm"`, poll pitch `source` llm/note, worker `gen=` logs); the dashboard shows the
clock + speed/traffic/ETA and 🧠-model / ⚙-template / 📝-note badges.
**E2E:** rush-hour speed < midday speed (deterministic), clock + ETA present, pitches carry a source — **passing**.

## Phase 12 — Real eyes: real photos of where he is ✅
`lib/perceive/photo.ts` fetches a real photo of the current city from Wikipedia (keyless, browser-UA),
caches it in `place_photo` (migration 0008); `getPlacePhoto` is cache→Wikipedia→null, `PHOTO_OFFLINE=1`
skips the network. The worker ensures the current city's photo each tick (async, cached); `/api/photo`
serves it; the dashboard shows the **real photo** of where he is (falling back to the stylized postcard).
The **Eyes VLM is rewired to look at the real photo** (downloaded via `fetchImageBase64`) instead of a
drawn scene — still `EYES_ENABLED`-gated/off by default on CPU. Verified live: moondream accurately
described the real Mahabalipuram photo (~17s, off the hot path).
**E2E:** `/api/photo` serves a cached photo; loop graceful with photos offline; eyes off by default — **passing**.

## Phase 11 — Viewer votes steer the route ✅
When Elango is heading to a city, a poll opens for **where to go after it**: `nearestCandidates` picks
nearby fresh options (plus any active quest target), and the LLM **pitches each** (specialty + why visit,
in his voice — `lib/organs/suggest.ts`, note fallback / `SUGGEST_OFFLINE`). Viewers vote (`POST /api/vote`,
tallied in `poll_vote`); on arrival `chooseNextDestination` makes the **voted destination win outright**
over quest/proximity. `world_state.poll` holds the open poll (migration 0007); `/api/poll` merges
candidates + live tallies; the dashboard shows a vote panel with pitches + counts.
**E2E:** poll opens with a pitch per candidate, votes tally, route steers to a non-default voted city — **passing**.

## Phase 10 — Dynamic path + live OpenStreetMap ✅
The route is no longer a fixed straight-line loop. `lib/journey`: a **city pool** (`route.ts`); real
**road geometry** from OSM via OSRM (`routing.ts`, keyless, cached in `leg_geometry` table, straight-line
fallback when offline / `ROUTING_OFFLINE=1`); `positionAlong`/`polylineKm` walk the polyline;
`destinations.ts` `chooseNextDestination` picks the next city on arrival (quest/detour target first,
else proximity + novelty). `runTick` takes the active `Leg`, walks it, and chooses the next destination
on arrival; the worker fetches/caches geometry and prefetches the next leg. Dashboard replaces the SVG
with an interactive **Leaflet + OpenStreetMap** (`app/ElangoMap.tsx`, client-only) drawing the road legs
+ a live marker; `/api/route` serves cities + cached geometry (migration 0006).
**E2E:** dynamic destinations (6 cities / 6 road legs), `/api/route` polylines, map mounts — **passing**.
The harness now runs a production `next build`+`next start` server (deterministic, no dev-compile flakiness).

## Phase 9 — Cold organs (optional, CPU-degraded, pluggable) ✅
`lib/organs`: **Hands** = deterministic self-contained SVG postcard (`postcard.ts`), rendered at
milestones (arrivals / shareable beats), attached inline. **Eyes** = real moondream VLM organ
(`eyes.ts`) that captions a pure-Node-rendered scene PNG (`png.ts` + `renderScenePng`); gated by
`eyesAvailable()` (EYES_ENABLED + model pulled) — **off by default on CPU** so the loop is unaffected.
**Dreams** = milestone stub (video skipped on CPU). Stored in `tick_event.{hands,eyes,dreams}`.
`scripts/eyes-demo.mts` proves the CPU VLM when moondream is present. Dashboard shows the latest
postcard + eyes observation.
**E2E:** postcards milestone-gated (not every tick), eyes off → loop intact, hot stays 0ms — **passing**.
(moondream pull was attempted; eyes is pluggable and runs once the model is local.)
