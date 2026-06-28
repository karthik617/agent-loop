# Elango

A living AI character that travels Tamil Nadu, streamed live, that viewers watch and
interact with. Built incrementally from three architecture specs (nervous system,
memory & relationships, emergent events). See [`docs/IMPLEMENTATION_PLAN.md`](docs/IMPLEMENTATION_PLAN.md).

**Stack:** Next.js + Postgres (pgvector) + local Ollama on CPU.

## Prerequisites

- Node 20+, Docker, and a running [Ollama](https://ollama.com) daemon.
- Pull the models: `ollama pull llama3.2:3b && ollama pull nomic-embed-text && ollama pull qwen3:4b`
  — `llama3.2:3b` voices the characters, `nomic-embed-text` powers memory recall, and `qwen3:4b`
  is the reasoning brain that makes each character's human-like life decisions (where to go, by what
  transport, when to rest or work). Decisions are slow on CPU by design; the world waits patiently.

## Setup

```bash
cp .env.example .env        # defaults work for local dev
npm install
npm run db:up               # Postgres + pgvector via Docker (host port 5433)
npm run db:setup            # enable pgvector + apply migrations
```

Then run the two processes (separate terminals):

```bash
npm run worker              # Elango's brain — the always-on tick loop
npm run dev                 # the dashboard → http://localhost:3000
```

His **pace is clock + traffic aware**: speed comes from the real OSM road time, scaled by a keyless
rush-hour traffic model and the in-world clock (so he crawls in the morning/evening peaks and rolls at
night). The dashboard shows his in-world time, speed, traffic, and ETA. Every generated line is tagged
by **provenance** — 🧠 model / ⚙ template / 📝 note (and `gen=` in the worker logs).

Useful worker env: `TICK_MS` (interval), `WORLD_MIN_PER_TICK` (in-world time per tick),
`MAX_TICKS` (stop after N — for demos/tests), `ROUTING_OFFLINE=1` (straight-line legs, no OSRM),
`OSRM_HOST` (override the router). The path is dynamic — Elango fetches real OSM road geometry
between cities (cached in Postgres) and picks his next destination on arrival; the dashboard shows it
on an interactive OpenStreetMap. **Viewers steer the route**: a poll of LLM-pitched nearby options opens
each leg (`/api/poll`), viewers vote (`/api/vote`), and the winner becomes his next stop. `SUGGEST_OFFLINE=1`
skips the pitch LLM calls (notes instead) for fast/offline runs.

Endpoints: `GET /api/health` · `GET /api/state` · `GET /api/stream` (SSE).

## Testing

```bash
npm test       # unit tests (vitest)
npm run e2e     # full end-to-end harness: infra + server + per-phase checks
```

Every phase appends its checks to `scripts/e2e.sh`; the whole suite must stay green so
each branch is tested against all prior features.
