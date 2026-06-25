# Elango

A living AI character that travels Tamil Nadu, streamed live, that viewers watch and
interact with. Built incrementally from three architecture specs (nervous system,
memory & relationships, emergent events). See [`docs/IMPLEMENTATION_PLAN.md`](docs/IMPLEMENTATION_PLAN.md).

**Stack:** Next.js + Postgres (pgvector) + local Ollama on CPU.

## Prerequisites

- Node 20+, Docker, and a running [Ollama](https://ollama.com) daemon.
- Pull the models: `ollama pull llama3.2:3b && ollama pull qwen2.5:7b && ollama pull nomic-embed-text`

## Setup

```bash
cp .env.example .env        # defaults work for local dev
npm install
npm run db:up               # Postgres + pgvector via Docker (host port 5433)
npm run db:bootstrap        # enable the pgvector extension
npm run dev                 # http://localhost:3000
```

Health probe: `GET /api/health` → `{ ok, db, ollama }`.

## Testing

```bash
npm test       # unit tests (vitest)
npm run e2e     # full end-to-end harness: infra + server + per-phase checks
```

Every phase appends its checks to `scripts/e2e.sh`; the whole suite must stay green so
each branch is tested against all prior features.
