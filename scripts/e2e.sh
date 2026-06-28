#!/usr/bin/env bash
# End-to-end harness. Each phase appends its own checks here; the whole script
# must stay green so every branch is tested against all prior features.
set -euo pipefail
cd "$(dirname "$0")/.."

# The suite is written for cold organs OFF (Phase 9 even asserts no eyes fire) and
# expects deterministic, fast worker bursts. Pin EYES off here so a dev .env that
# enables it (EYES_ENABLED=1 for live viewing) can't saturate CPU Ollama and starve
# the warm Voice past its timeout. loadEnvFile() does not override an existing var.
export EYES_ENABLED=0

# Phase 17: pin the decision brain OFF (deterministic fallback, not the slow live qwen3)
# and collapse dwell windows to ~1 tick so the bursts stay fast + deterministic. Phases
# that want real lingering (Phase 17) override the dwell knobs locally.
export NAVIGATOR_OFFLINE=1
export SETTLE_DAYS=0 EXPLORE_DAYS=0 REST_DAYS=0 WORK_DAYS=0

# Kill any orphaned worker / dev-server strays from prior runs — they keep ticking
# real-time events into the DB (eyes, weather beats) and break deterministic checks.
pkill -9 -f "agent-loop.*worker/index" 2>/dev/null || true
pkill -9 -f "agent-loop/node_modules/.bin/next" 2>/dev/null || true

PORT="${E2E_PORT:-3100}"
BASE="http://localhost:${PORT}"
SERVER_PID=""

cleanup() {
  # SERVER_PID is a session/group leader (started via setsid); kill the whole
  # group so the `next` child dies too — otherwise it holds the port.
  [ -n "$SERVER_PID" ] && kill -- -"$SERVER_PID" 2>/dev/null || true
}
trap cleanup EXIT

say() { printf "\n\033[1;36m== %s ==\033[0m\n" "$1"; }
pass() { printf "\033[1;32m✓ %s\033[0m\n" "$1"; }
fail() { printf "\033[1;31m✗ %s\033[0m\n" "$1"; exit 1; }

# --- infra ---------------------------------------------------------------
say "Postgres + pgvector"
docker compose up -d db >/dev/null
for i in $(seq 1 30); do
  if docker compose exec -T db pg_isready -U elango -d elango >/dev/null 2>&1; then break; fi
  sleep 1
  [ "$i" = 30 ] && fail "Postgres did not become ready"
done
npm run -s db:bootstrap
npm run -s db:migrate
# Phases 0–13 are single-bot (Elango). Wipe any cast so the legacy worker bursts
# tick only Elango; the Phase 15 block seeds its own deterministic cast.
docker compose exec -T db psql -U elango -d elango -c \
  "DELETE FROM bot_relationship; DELETE FROM scenario; DELETE FROM encounter_state; DELETE FROM bot; DELETE FROM world_clock;" >/dev/null
pass "database up, pgvector enabled, migrations applied"

# --- brain: run a bounded burst of ticks (Phase 1) -----------------------
say "Worker — bounded tick burst"
docker compose exec -T db psql -U elango -d elango -c \
  "TRUNCATE tick_event RESTART IDENTITY; DELETE FROM world_state;" >/dev/null
# MOCK_WEATHER keeps the burst deterministic (no Open-Meteo dependency in CI).
# VOICE_LIMIT caps real Ollama calls so the burst stays fast.
MAX_TICKS=24 TICK_MS=20 MOCK_HOUR=6 WORLD_MIN_PER_TICK=40 MOCK_WEATHER=thunderstorm:38 \
  VOICE_LIMIT=2 npm run -s worker >/tmp/elango-e2e-worker.log 2>&1 \
  || { cat /tmp/elango-e2e-worker.log; fail "worker run failed"; }
pass "worker produced ticks"

# --- app server (production build — deterministic, no on-demand compile) ----
say "Next.js server (build + start)"
npm run -s build >/tmp/elango-e2e-build.log 2>&1 || { tail -30 /tmp/elango-e2e-build.log; fail "build failed"; }
setsid npm run -s start -- -p "$PORT" >/tmp/elango-e2e-server.log 2>&1 &
SERVER_PID=$!
for i in $(seq 1 60); do
  if curl -sf "${BASE}/api/health" >/dev/null 2>&1; then break; fi
  sleep 1
  [ "$i" = 60 ] && { cat /tmp/elango-e2e-server.log; fail "server did not start"; }
done

# ========================================================================
# PHASE 0 — foundation
# ========================================================================
say "Phase 0 — /api/health"
BODY="$(curl -s "${BASE}/api/health")"
echo "$BODY"
node -e '
  const r = JSON.parse(process.argv[1]);
  if (!r.db?.ok)        { console.error("db not ok"); process.exit(1); }
  if (!r.db?.vector)    { console.error("pgvector missing"); process.exit(1); }
  if (!r.ollama?.ok)    { console.error("ollama unreachable"); process.exit(1); }
  if (r.ollama.missing?.length) { console.error("missing models:", r.ollama.missing); process.exit(1); }
  if (!r.ok)            { console.error("overall not ok"); process.exit(1); }
' "$BODY" || fail "health check failed"
pass "Phase 0 health OK"

# ========================================================================
# PHASE 1 — core loop (hot tier only)
# ========================================================================
say "Phase 1 — /api/state (loop + hot-path budget)"
BODY="$(curl -s "${BASE}/api/state")"
node -e '
  const r = JSON.parse(process.argv[1]);
  const evs = r.events ?? [];
  if (evs.length < 20)              { console.error("too few events:", evs.length); process.exit(1); }
  // hot path must always clear the 200ms liveness budget
  const maxHot = Math.max(...evs.map(e => e.hotMs ?? 0));
  if (maxHot >= 200)                { console.error("hot path too slow:", maxHot); process.exit(1); }
  // events are append-only & ordered
  for (let i = 1; i < evs.length; i++)
    if (evs[i].seq <= evs[i-1].seq) { console.error("seq not increasing"); process.exit(1); }
  // the journey actually moved and visited more than the start city
  if (!(r.state?.totalKm > 0))      { console.error("did not travel"); process.exit(1); }
  const cities = new Set(evs.map(e => e.perceive.city));
  if (cities.size < 2)              { console.error("only one city seen"); process.exit(1); }
  // every event carries a non-empty hot story line (no LLM on the path)
  if (!evs.every(e => e.act?.storyTemplate?.length > 0)) { console.error("missing story line"); process.exit(1); }
  console.log(`  ${evs.length} events · maxHot=${maxHot}ms · ${r.state.totalKm.toFixed(0)}km · cities=${cities.size}`);
' "$BODY" || fail "Phase 1 state check failed"
pass "Phase 1 core loop OK"

say "Phase 1 — / dashboard renders"
dashboard_ok() {
  for i in $(seq 1 15); do
    curl -s --max-time 10 "${BASE}/" | grep -q "Elango" && return 0
    sleep 1
  done
  return 1
}
dashboard_ok || fail "dashboard did not render Elango"
pass "Phase 1 dashboard OK"

# ========================================================================
# PHASE 2 — perceive (real weather + sky)
# ========================================================================
say "Phase 2 — real senses fold into perceive"
BODY="$(curl -s "${BASE}/api/state")"
node -e '
  const r = JSON.parse(process.argv[1]);
  const evs = r.events ?? [];
  if (!evs.length) { console.error("no events"); process.exit(1); }
  if (!evs.every(e => typeof e.perceive.moon === "string" && e.perceive.moon !== "unknown"))
    { console.error("moon phase missing"); process.exit(1); }
  if (!evs.every(e => e.perceive.weather === "thunderstorm"))
    { console.error("weather not threaded"); process.exit(1); }
  if (!evs.every(e => e.perceive.tempC === 38))
    { console.error("temperature not threaded"); process.exit(1); }
  if (!evs.some(e => /Thunder/.test(e.act.storyTemplate)))
    { console.error("weather aside never spoken"); process.exit(1); }
  console.log(`  weather+temp+moon (${evs[0].perceive.moon}) threaded; aside spoken`);
' "$BODY" || fail "Phase 2 perceive check failed"
pass "Phase 2 perceive OK"

# ========================================================================
# PHASE 3 — warm tier: Voice (Ollama, attached late)
# ========================================================================
say "Phase 3 — Voice attaches off the hot path (Ollama)"
BODY="$(curl -s "${BASE}/api/state")"
node -e '
  const r = JSON.parse(process.argv[1]);
  const voiced = (r.events ?? []).filter(e => e.voice && e.voice.text && e.voice.text.length > 0);
  if (!voiced.length)                              { console.error("no voice attached"); process.exit(1); }
  if (!voiced.every(e => typeof e.voice.ms === "number")) { console.error("voice latency missing"); process.exit(1); }
  // the warm result attaches WITHOUT removing the instant hot template
  if (!voiced.every(e => e.act.storyTemplate?.length > 0)) { console.error("hot template lost"); process.exit(1); }
  if (!voiced.every(e => e.decide.route.includes("voice")))  { console.error("voiced event was not routed"); process.exit(1); }
  console.log(`  ${voiced.length} voiced · e.g. "${voiced[0].voice.text.slice(0,56)}…" (${voiced[0].voice.ms}ms)`);
' "$BODY" || fail "Phase 3 voice check failed"
pass "Phase 3 Voice OK"

say "Phase 3 — graceful degradation (Ollama unreachable)"
docker compose exec -T db psql -U elango -d elango -c \
  "TRUNCATE tick_event RESTART IDENTITY; DELETE FROM world_state;" >/dev/null
OLLAMA_HOST="http://127.0.0.1:1" VOICE_TIMEOUT_MS=3000 MOCK_WEATHER=thunderstorm:38 \
  MAX_TICKS=3 TICK_MS=20 MOCK_HOUR=10 VOICE_LIMIT=3 \
  npm run -s worker >/tmp/elango-e2e-degrade.log 2>&1 \
  || { cat /tmp/elango-e2e-degrade.log; fail "degraded worker crashed"; }
EVTS=$(docker compose exec -T db psql -U elango -d elango -tA -c "SELECT count(*) FROM tick_event;")
VOICED=$(docker compose exec -T db psql -U elango -d elango -tA -c "SELECT count(*) FROM tick_event WHERE voice IS NOT NULL;")
[ "$EVTS" -ge 3 ] || fail "loop did not keep ticking with Ollama down (events=$EVTS)"
[ "$VOICED" = "0" ] || fail "voice should be null when Ollama is down (voiced=$VOICED)"
pass "degradation OK — $EVTS ticks, template lines stood, 0 voice"

# ========================================================================
# PHASE 4 — viewer chat + durable identity
# ========================================================================
say "Phase 4 — chat: session cookie + instant warmup + late reply"
JAR=/tmp/elango-e2e-cookies.txt
rm -f "$JAR"
RESP="$(curl -s -c "$JAR" -X POST "${BASE}/api/chat" \
  -H 'content-type: application/json' \
  -d '{"text":"Machan, what are you eating today?","handle":"arjun"}')"
SEQ="$(node -e '
  const r = JSON.parse(process.argv[1]);
  if (!r.seq || !r.warmup) { console.error("no seq/warmup"); process.exit(1); }
  if (r.handle !== "arjun") { console.error("handle not echoed"); process.exit(1); }
  console.log(r.seq);
' "$RESP")" || fail "chat POST failed: $RESP"
grep -q elango_sid "$JAR" || fail "session cookie not set"
pass "warmup returned (seq=$SEQ), session cookie set"

say "Phase 4 — reply attaches to the shared feed"
for i in $(seq 1 30); do
  REPLY="$(curl -s "${BASE}/api/state" | node -e '
    const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
    const e = (r.events || []).find((e) => e.seq == process.argv[1]);
    process.stdout.write(e && e.voice && e.voice.text ? e.voice.text : "");
  ' "$SEQ")"
  [ -n "$REPLY" ] && break
  sleep 1
  [ "$i" = 30 ] && fail "chat reply never attached"
done
curl -s "${BASE}/api/state" | node -e '
  const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
  const e = (r.events || []).find((e) => e.seq == process.argv[1]);
  if (!e || e.kind !== "chat")          { console.error("chat event missing/mis-kinded"); process.exit(1); }
  if (e.perceive.chat?.handle !== "arjun") { console.error("handle not recorded"); process.exit(1); }
  if (!e.perceive.chat?.message)        { console.error("message not recorded"); process.exit(1); }
  if (!e.perceive.chat?.sessionId)      { console.error("session not recorded"); process.exit(1); }
' "$SEQ" || fail "chat event check failed"
echo "  reply: ${REPLY:0:64}…"
pass "Phase 4 chat OK"

# ========================================================================
# PHASE 5 — semantic memory + recall (pgvector)
# ========================================================================
say "Phase 5 — recall grounds the reply"
docker compose exec -T db psql -U elango -d elango -c \
  "TRUNCATE semantic_fact RESTART IDENTITY;" >/dev/null
TSX="./node_modules/.bin/tsx --env-file-if-exists=.env"
$TSX scripts/seed-fact.mts self "Elango's favourite drink is strong filter coffee" 0.8 >/dev/null \
  || fail "seed fact failed (embedding?)"
$TSX scripts/seed-fact.mts self "Elango is a little afraid of deep water" 0.8 >/dev/null \
  || fail "seed fact 2 failed"
RESP="$(curl -s -b "$JAR" -X POST "${BASE}/api/chat" \
  -H 'content-type: application/json' \
  -d '{"text":"what do you like to drink in the mornings, machan?","handle":"ravi"}')"
SEQ="$(node -e 'const r=JSON.parse(process.argv[1]); if(!r.seq){process.exit(1)}; console.log(r.seq)' "$RESP")" \
  || fail "recall chat POST failed: $RESP"
curl -s "${BASE}/api/state" | node -e '
  const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
  const e = (r.events || []).find((e) => e.seq == process.argv[1]);
  if (!e)                       { console.error("chat event missing"); process.exit(1); }
  const mem = e.perceive.memory || [];
  if (!mem.length)              { console.error("nothing recalled"); process.exit(1); }
  if (!/filter coffee/i.test(mem[0])) { console.error("wrong fact ranked first:", mem); process.exit(1); }
  console.log(`  recalled (top): ${mem[0]}`);
' "$SEQ" || fail "Phase 5 recall check failed"
pass "Phase 5 recall OK"

# ========================================================================
# PHASE 6 — relationships + the sleep pass
# ========================================================================
say "Phase 6 — a profile builds across chats"
JAR6=/tmp/elango-e2e-cookies6.txt
rm -f "$JAR6"
psql() { docker compose exec -T db psql -U elango -d elango -tA -c "$1"; }
psql "DELETE FROM person WHERE handle='deepa';" >/dev/null  # clean slate (person persists across runs)
for msg in "Hi machan, I'm Deepa from Madurai" "Do you like temple festivals?" "Stay safe on the road!"; do
  curl -s -c "$JAR6" -b "$JAR6" -X POST "${BASE}/api/chat" \
    -H 'content-type: application/json' \
    -d "$(node -e 'console.log(JSON.stringify({text:process.argv[1],handle:"deepa"}))' "$msg")" >/dev/null
done
CHATS="$(psql "SELECT (deeds->>'chats')::int FROM person WHERE handle='deepa';")"
BOND="$(psql "SELECT bond FROM person WHERE handle='deepa';")"
[ "$CHATS" -ge 3 ] || fail "profile did not count chats (got '$CHATS')"
[ "$BOND" = "friend" ] || fail "bond should be friend after 3 chats (got '$BOND')"
pass "profile built — deepa: $CHATS chats, bond=$BOND"

say "Phase 6 — sleep pass: diary + profile summary + decay"
$TSX scripts/sleep.mts >/tmp/elango-e2e-sleep.log 2>&1 || { cat /tmp/elango-e2e-sleep.log; fail "sleep pass crashed"; }
cat /tmp/elango-e2e-sleep.log
DIARY="$(psql "SELECT count(*) FROM diary;")"
SUMLEN="$(psql "SELECT length(summary) FROM person WHERE handle='deepa';")"
[ "$DIARY" -ge 1 ] || fail "no diary entry written"
[ "${SUMLEN:-0}" -ge 1 ] || fail "person summary not refreshed"
pass "sleep pass OK — $DIARY diary entr(y/ies), summary refreshed (${SUMLEN} chars)"

say "Phase 6 — 'missed you' on a returning viewer"
psql "UPDATE person SET last_seen = now() - interval '3 days' WHERE handle='deepa';" >/dev/null
RESP="$(curl -s -c "$JAR6" -b "$JAR6" -X POST "${BASE}/api/chat" \
  -H 'content-type: application/json' -d '{"text":"Machan, I am back!","handle":"deepa"}')"
node -e '
  const r = JSON.parse(process.argv[1]);
  if (r.returning !== true) { console.error("expected returning=true, got", r.returning); process.exit(1); }
' "$RESP" || fail "returning flag not set for long-absent viewer"
pass "Phase 6 relationships OK — returning viewer recognised"

# ========================================================================
# PHASE 7 — emergent events: signals → scored, paced beats
# ========================================================================
say "Phase 7 — beats fire and are paced (not every tick)"
docker compose exec -T db psql -U elango -d elango -c \
  "TRUNCATE tick_event RESTART IDENTITY; DELETE FROM world_state;" >/dev/null
MAX_TICKS=16 TICK_MS=15 MOCK_HOUR=10 WORLD_MIN_PER_TICK=40 VOICE_LIMIT=0 MOCK_SIGNAL=mood \
  npm run -s worker >/tmp/elango-e2e-beats.log 2>&1 || { cat /tmp/elango-e2e-beats.log; fail "beat worker crashed"; }
curl -s "${BASE}/api/state" | node -e '
  const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
  const evs = r.events || [];
  const beats = evs.filter((e) => e.world);
  if (!beats.length)                 { console.error("no beats fired"); process.exit(1); }
  if (beats.length >= evs.length)    { console.error("beats not paced (fired every tick)"); process.exit(1); }
  const b = beats[0];
  if (b.act.storyTemplate !== b.world.text) { console.error("beat text not folded into the line"); process.exit(1); }
  if (b.decide.mood !== "exhilarated")      { console.error("mood beat did not override mood"); process.exit(1); }
  const maxHot = Math.max(...evs.map((e) => e.hotMs ?? 0));
  if (maxHot >= 200)                 { console.error("hot path blew the budget:", maxHot); process.exit(1); }
  console.log(`  ${beats.length}/${evs.length} ticks were beats — paced; hot stayed ${maxHot}ms`);
' || fail "Phase 7 pacing check failed"
pass "Phase 7 pacing OK"

say "Phase 7 — a festival becomes a quest arc"
docker compose exec -T db psql -U elango -d elango -c \
  "TRUNCATE tick_event RESTART IDENTITY; DELETE FROM world_state;" >/dev/null
# one tick: the quest beat fires + sets the arc; MOCK_WEATHER keeps real-weather
# beats from sneaking in, and a single tick means no later detour can overwrite it.
MAX_TICKS=1 TICK_MS=15 MOCK_HOUR=10 MOCK_WEATHER=clear VOICE_LIMIT=0 MOCK_SIGNAL=quest \
  npm run -s worker >/tmp/elango-e2e-quest.log 2>&1 || { cat /tmp/elango-e2e-quest.log; fail "quest worker crashed"; }
curl -s "${BASE}/api/state" | node -e '
  const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
  if (!r.state?.quest)                       { console.error("no quest set"); process.exit(1); }
  if (r.state.quest.targetCity !== "Madurai") { console.error("wrong quest target:", r.state.quest); process.exit(1); }
  const q = (r.events || []).find((e) => e.world && e.world.beat === "quest");
  if (!q)                                     { console.error("no quest beat in feed"); process.exit(1); }
  console.log(`  quest: ${r.state.quest.text} (→ ${r.state.quest.targetCity})`);
' || fail "Phase 7 quest check failed"
pass "Phase 7 emergent events OK"

# ========================================================================
# PHASE 8 — support loop, stakes, budget guard
# ========================================================================
say "Phase 8 — peril triggers a rescue, a gift saves him"
docker compose exec -T db psql -U elango -d elango -c \
  "TRUNCATE tick_event RESTART IDENTITY; DELETE FROM world_state;" >/dev/null
psql "DELETE FROM person WHERE handle='hero';" >/dev/null  # clean slate (person persists across runs)
# MOCK_WEATHER keeps the seed deterministic — real weather (e.g. a live thunderstorm
# at the start city) would otherwise fire a mood beat that masks the peril mood.
seed_tick() { MAX_TICKS=1 TICK_MS=10 MOCK_HOUR=10 MOCK_WEATHER=clear VOICE_LIMIT=0 npm run -s worker >/dev/null 2>&1; }
seed_tick                                                  # seed world_state
psql "UPDATE world_state SET energy = 10;" >/dev/null      # drive him into peril
seed_tick                                                  # one tick recomputes peril
curl -s "${BASE}/api/state" | node -e '
  const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
  if (!r.state?.needsHelp)            { console.error("needsHelp not set at low energy"); process.exit(1); }
  if (!r.state?.peril)               { console.error("no peril text"); process.exit(1); }
  if (r.state.mood !== "desperate")  { console.error("mood not desperate:", r.state.mood); process.exit(1); }
' || fail "Phase 8 peril check failed"
pass "peril raised — rescue banner conditions met"

RESP="$(curl -s -c /tmp/elango-e2e-hero.txt -X POST "${BASE}/api/support" \
  -H 'content-type: application/json' -d '{"kind":"coffee","handle":"hero"}')"
node -e '
  const r = JSON.parse(process.argv[1]);
  if (!r.ok)               { console.error("support not accepted:", r); process.exit(1); }
  if (r.bond !== "patron") { console.error("a funder should become patron, got", r.bond); process.exit(1); }
' "$RESP" || fail "support POST failed: $RESP"
seed_tick                                                  # worker folds the coffee in
curl -s "${BASE}/api/state" | node -e '
  const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
  if (r.state.needsHelp)        { console.error("still in peril after coffee"); process.exit(1); }
  if (!(r.state.energy > 15))   { console.error("energy not restored:", r.state.energy); process.exit(1); }
' || fail "Phase 8 rescue check failed"
COFFEES="$(psql "SELECT (deeds->>'coffees')::int FROM person WHERE handle='hero';")"
[ "$COFFEES" = "1" ] || fail "coffee deed not recorded (got '$COFFEES')"
pass "rescue complete — coffee folded, peril cleared, patron credited"

say "Phase 8 — budget guard caps expensive voice"
docker compose exec -T db psql -U elango -d elango -c \
  "TRUNCATE tick_event RESTART IDENTITY; DELETE FROM world_state;" >/dev/null
MAX_TICKS=10 TICK_MS=15 MOCK_HOUR=10 WORLD_MIN_PER_TICK=40 BUDGET_HOURLY=1 MOCK_SIGNAL=mood \
  npm run -s worker >/tmp/elango-e2e-budget.log 2>&1 || { cat /tmp/elango-e2e-budget.log; fail "budget worker crashed"; }
curl -s "${BASE}/api/state" | node -e '
  const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
  const evs = r.events || [];
  const voiced = evs.filter((e) => e.voice).length;
  const beats = evs.filter((e) => e.world).length;
  if (voiced > 1)   { console.error("budget guard failed — voiced", voiced, "(cap 1)"); process.exit(1); }
  if (beats < 1)    { console.error("expected beats to still fire"); process.exit(1); }
  if (!evs.every((e) => e.act.storyTemplate?.length > 0)) { console.error("lines missing under budget"); process.exit(1); }
  console.log(`  ${beats} beats fired, only ${voiced} earned voice (hourly cap 1)`);
' || fail "Phase 8 budget check failed"
pass "Phase 8 budget guard OK"

# ========================================================================
# PHASE 9 — cold organs (pluggable; postcards on CPU, vision off by default)
# ========================================================================
say "Phase 9 — postcards at milestones; cold organs off don't disturb the loop"
docker compose exec -T db psql -U elango -d elango -c \
  "TRUNCATE tick_event RESTART IDENTITY; DELETE FROM world_state;" >/dev/null
# no EYES_ENABLED → Eyes/Dreams stay off; the loop must be unaffected
# WORLD_MIN_PER_TICK is large so the (now worldwide) legs are reached within the burst → arrivals → postcards
MAX_TICKS=14 TICK_MS=15 MOCK_HOUR=8 WORLD_MIN_PER_TICK=250 VOICE_LIMIT=0 \
  npm run -s worker >/tmp/elango-e2e-organs.log 2>&1 || { cat /tmp/elango-e2e-organs.log; fail "organs worker crashed"; }
curl -s "${BASE}/api/state" | node -e '
  const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
  const evs = r.events || [];
  const cards = evs.filter((e) => e.hands);
  if (!cards.length)              { console.error("no postcards rendered at milestones"); process.exit(1); }
  if (cards.length >= evs.length) { console.error("postcards fired every tick (not milestone-gated)"); process.exit(1); }
  const c = cards[0];
  if (!c.hands.dataUri.startsWith("data:image/svg")) { console.error("postcard is not a self-contained SVG"); process.exit(1); }
  if (!c.hands.caption)            { console.error("postcard has no caption"); process.exit(1); }
  // Eyes/Dreams are off on CPU by default — must not appear, loop must be intact
  if (evs.some((e) => e.eyes))     { console.error("eyes fired though disabled"); process.exit(1); }
  const maxHot = Math.max(...evs.map((e) => e.hotMs ?? 0));
  if (maxHot >= 200)              { console.error("hot path blew budget with organs:", maxHot); process.exit(1); }
  console.log(`  ${cards.length}/${evs.length} ticks got a postcard (milestone-gated); eyes off; hot ${maxHot}ms`);
' || fail "Phase 9 cold-organs check failed"
pass "Phase 9 cold organs OK"

# ========================================================================
# PHASE 10 — dynamic path (OSM road geometry) + live map
# ========================================================================
say "Phase 10 — dynamic destinations along cached road geometry"
docker compose exec -T db psql -U elango -d elango -c \
  "TRUNCATE tick_event RESTART IDENTITY; DELETE FROM world_state; TRUNCATE leg_geometry;" >/dev/null
# ROUTING_OFFLINE keeps E2E deterministic (straight-line legs, no OSRM network);
# real OSM geometry is exercised by the worker smoke run + npm run build-route.
MAX_TICKS=30 TICK_MS=12 MOCK_HOUR=8 WORLD_MIN_PER_TICK=150 VOICE_LIMIT=0 ROUTING_OFFLINE=1 \
  npm run -s worker >/tmp/elango-e2e-route.log 2>&1 || { cat /tmp/elango-e2e-route.log; fail "dynamic-path worker crashed"; }
VISITED="$(psql "SELECT jsonb_array_length(visited) FROM world_state;")"
LEGS="$(psql "SELECT count(*) FROM leg_geometry;")"
[ "${VISITED:-0}" -ge 3 ] || fail "path not dynamic — only $VISITED cities visited"
[ "${LEGS:-0}" -ge 2 ] || fail "expected multiple distinct legs travelled (got $LEGS)"
pass "dynamic path — $VISITED cities visited across $LEGS road legs"

say "Phase 10 — /api/route serves map geometry"
curl -s "${BASE}/api/route" | node -e '
  const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
  if (!Array.isArray(r.cities) || r.cities.length < 5) { console.error("city pool missing"); process.exit(1); }
  if (!Array.isArray(r.legs) || !r.legs.length)        { console.error("no leg geometry served"); process.exit(1); }
  const leg = r.legs[0];
  if (!Array.isArray(leg.points) || leg.points.length < 2)        { console.error("leg has no polyline"); process.exit(1); }
  if (!Array.isArray(leg.points[0]) || leg.points[0].length !== 2) { console.error("points not [lat,lon]"); process.exit(1); }
  console.log(`  ${r.cities.length} cities, ${r.legs.length} road legs on the map`);
' || fail "Phase 10 map-data check failed"
# the dashboard now mounts the Leaflet map (client-only) instead of the SVG
dashboard_ok || fail "dashboard did not render"
pass "Phase 10 dynamic map OK"

# ========================================================================
# PHASE 11 — viewer votes steer the next destination
# ========================================================================
say "Phase 11 — a poll opens with pitched candidates"
docker compose exec -T db psql -U elango -d elango -c \
  "TRUNCATE tick_event RESTART IDENTITY; DELETE FROM world_state; TRUNCATE leg_geometry; TRUNCATE poll_vote;" >/dev/null
# WORLD_MIN_PER_TICK is large so the (now worldwide) legs are covered in a few ticks
SEEDW="MAX_TICKS=1 TICK_MS=10 ROUTING_OFFLINE=1 SUGGEST_OFFLINE=1 VOICE_LIMIT=0 WORLD_MIN_PER_TICK=400"
env $SEEDW npm run -s worker >/dev/null 2>&1 || fail "seed worker crashed"
POLL="$(curl -s "${BASE}/api/poll")"
VOTECITY="$(node -e '
  const r = JSON.parse(process.argv[1]);
  const p = r.poll;
  if (!p || !p.candidates || p.candidates.length < 2) { console.error("no poll with candidates"); process.exit(1); }
  if (!p.candidates.every((c) => c.pitch)) { console.error("a candidate has no pitch"); process.exit(1); }
  // pick the LAST candidate (not the nearest default) to prove steering
  process.stdout.write(p.candidates[p.candidates.length - 1].city);
' "$POLL")" || fail "Phase 11 poll check failed: $POLL"
pass "poll open — voting for '$VOTECITY' (a non-default option)"

say "Phase 11 — votes are tallied and steer his route"
JARV=/tmp/elango-e2e-voter.txt
for n in 1 2 3; do
  curl -s -c "$JARV" -b "$JARV" -X POST "${BASE}/api/vote" \
    -H 'content-type: application/json' \
    -d "$(node -e 'console.log(JSON.stringify({city:process.argv[1],handle:"voter"}))' "$VOTECITY")" >/dev/null
done
curl -s "${BASE}/api/poll" | node -e '
  const r = JSON.parse(require("fs").readFileSync(0,"utf8"));
  const c = r.poll.candidates.find((c) => c.city === process.argv[1]);
  if (!c || c.votes < 1) { console.error("votes not tallied"); process.exit(1); }
' "$VOTECITY" || fail "votes not tallied"
# let him reach the decision city and pick the voted destination
env MAX_TICKS=8 TICK_MS=12 ROUTING_OFFLINE=1 SUGGEST_OFFLINE=1 VOICE_LIMIT=0 WORLD_MIN_PER_TICK=400 npm run -s worker >/dev/null 2>&1 || fail "route worker crashed"
STEERED="$(docker compose exec -T db psql -U elango -d elango -tA -c \
  "SELECT (to_city = '$VOTECITY') OR (visited ? '$VOTECITY') FROM world_state;")"
[ "$STEERED" = "t" ] || fail "vote did not steer the route (voted '$VOTECITY', not taken)"
pass "Phase 11 votes steer OK — he headed to the voted city '$VOTECITY'"

# ========================================================================
# PHASE 12 — real eyes: a real photo of where he is
# ========================================================================
say "Phase 12 — real place photo via /api/photo"
docker compose exec -T db psql -U elango -d elango -c "TRUNCATE place_photo;" >/dev/null
# seed a known photo (deterministic; live Wikipedia fetch verified out-of-band)
psql "INSERT INTO place_photo (city,url,credit,page_url,source) VALUES
  ('Madurai','https://upload.wikimedia.org/x/madurai.jpg','Madurai · via Wikipedia','https://en.wikipedia.org/wiki/Madurai','wikipedia')
  ON CONFLICT (city) DO NOTHING;" >/dev/null
curl -s "${BASE}/api/photo?city=Madurai" | node -e '
  const r = JSON.parse(require("fs").readFileSync(0,"utf8"));
  if (!r.photo)                                 { console.error("no photo returned"); process.exit(1); }
  if (!r.photo.url.startsWith("https://"))       { console.error("bad photo url"); process.exit(1); }
  if (!/Wikipedia/.test(r.photo.credit))         { console.error("no credit"); process.exit(1); }
  console.log(`  photo: ${r.photo.credit}`);
' || fail "Phase 12 photo API failed"
pass "real photo served + cached"

say "Phase 12 — loop unaffected with photos offline; eyes stay off by default"
docker compose exec -T db psql -U elango -d elango -c "TRUNCATE tick_event RESTART IDENTITY; DELETE FROM world_state;" >/dev/null
MAX_TICKS=5 TICK_MS=15 ROUTING_OFFLINE=1 SUGGEST_OFFLINE=1 PHOTO_OFFLINE=1 VOICE_LIMIT=0 \
  npm run -s worker >/tmp/elango-e2e-photo.log 2>&1 || { cat /tmp/elango-e2e-photo.log; fail "photo worker crashed"; }
EYESN="$(psql "SELECT count(*) FROM tick_event WHERE eyes IS NOT NULL;")"
EVN="$(psql "SELECT count(*) FROM tick_event;")"
[ "${EVN:-0}" -ge 5 ] || fail "loop did not tick with photos offline (events=$EVN)"
[ "$EYESN" = "0" ] || fail "eyes fired though disabled (eyes=$EYESN)"
pass "Phase 12 real eyes OK — $EVN ticks, photos graceful offline, eyes off ($EYESN)"

# ========================================================================
# PHASE 13 — sense of time + traffic-aware pace + content provenance
# ========================================================================
firstSpeed() {  # speed (km/h) of the first moving event in /api/state
  curl -s "${BASE}/api/state" | node -e '
    const r = JSON.parse(require("fs").readFileSync(0,"utf8"));
    const e = (r.events||[]).find((e) => (e.act.movedKm ?? 0) > 0);
    if (!e) { console.error("no moving event"); process.exit(1); }
    if (typeof e.act.speedKmh !== "number") { console.error("no speedKmh"); process.exit(1); }
    if (!e.act.traffic) { console.error("no traffic label"); process.exit(1); }
    if (!/· \d\d:\d\d IST/.test(e.perceive.clock||"")) { console.error("no clock"); process.exit(1); }
    if (!(e.act.etaMin > 0)) { console.error("no ETA"); process.exit(1); }
    process.stdout.write(String(e.act.speedKmh));
  '
}

say "Phase 13 — rush hour vs midday pace (traffic slows him)"
docker compose exec -T db psql -U elango -d elango -c "TRUNCATE tick_event RESTART IDENTITY; DELETE FROM world_state;" >/dev/null
MAX_TICKS=4 TICK_MS=12 ROUTING_OFFLINE=1 SUGGEST_OFFLINE=1 VOICE_LIMIT=0 MOCK_HOUR=8 WORLD_MIN_PER_TICK=30 \
  npm run -s worker >/dev/null 2>&1 || fail "rush worker crashed"
RUSH="$(firstSpeed)" || fail "rush telemetry missing"
docker compose exec -T db psql -U elango -d elango -c "TRUNCATE tick_event RESTART IDENTITY; DELETE FROM world_state;" >/dev/null
MAX_TICKS=4 TICK_MS=12 ROUTING_OFFLINE=1 SUGGEST_OFFLINE=1 VOICE_LIMIT=0 MOCK_HOUR=11 WORLD_MIN_PER_TICK=30 \
  npm run -s worker >/dev/null 2>&1 || fail "midday worker crashed"
MID="$(firstSpeed)" || fail "midday telemetry missing"
[ "$RUSH" -lt "$MID" ] || fail "traffic did not slow him (rush=$RUSH midday=$MID km/h)"
pass "pace OK — rush ${RUSH}km/h < midday ${MID}km/h; clock + ETA present"

say "Phase 13 — content provenance (LLM vs fallback)"
curl -s "${BASE}/api/poll" | node -e '
  const r = JSON.parse(require("fs").readFileSync(0,"utf8"));
  if (!r.poll || !r.poll.candidates.length) { console.error("no poll"); process.exit(1); }
  if (!r.poll.candidates.every((c) => c.source)) { console.error("candidate missing source tag"); process.exit(1); }
  console.log(`  poll pitches tagged: ${r.poll.candidates.map((c)=>c.source).join(", ")}`);
' || fail "provenance tags missing"
pass "Phase 13 provenance OK — content tagged llm/note/template"

# ========================================================================
# PHASE 15 — a living cast: per-bot ticks, encounters, scripted scenarios
# ========================================================================
say "Phase 15 — a procedurally-generated cast lives, meets, and is steered"
# clean slate, then seed a deterministic 3-bot world (Elango + 2 generated)
docker compose exec -T db psql -U elango -d elango -c \
  "DELETE FROM bot_relationship; DELETE FROM scenario; DELETE FROM encounter_state; DELETE FROM bot; DELETE FROM world_state; TRUNCATE tick_event RESTART IDENTITY; DELETE FROM world_clock;" >/dev/null
npm run -s db:seed-cast -- --count 2 --seed 1 >/tmp/elango-e2e-seedcast.log 2>&1 \
  || { cat /tmp/elango-e2e-seedcast.log; fail "seed-cast failed"; }
CASTN="$(psql "SELECT count(*) FROM bot;")"
[ "$CASTN" -ge 3 ] || fail "cast not seeded (bots=$CASTN)"

# tick 1: every bot ticks from its own start city; force an ambient event (Phase 17:
# the director is light — it colours moods with festivals/storms, it does not puppeteer).
env MAX_TICKS=1 TICK_MS=20 MOCK_HOUR=14 MOCK_WEATHER=clear ROUTING_OFFLINE=1 SUGGEST_OFFLINE=1 \
  PHOTO_OFFLINE=1 VOICE_LIMIT=0 DIALOGUE_OFFLINE=1 MOCK_SCENARIO=festival \
  npm run -s worker >/tmp/elango-e2e-cast1.log 2>&1 || { cat /tmp/elango-e2e-cast1.log; fail "cast tick 1 crashed"; }
AMBIENT="$(psql "SELECT count(*) FROM tick_event WHERE kind='scenario';")"
[ "$AMBIENT" -ge 1 ] || fail "the light director fired no ambient event/beat"
BONDSUM0="$(psql "SELECT coalesce(round(sum(bond)::numeric,3),0) FROM bot_relationship;")"

# force the cast together so they actually meet, then tick again
psql "UPDATE world_state SET city='Madurai', lat=9.9252, lon=78.1198, from_city='Madurai', to_city='Bengaluru', progress=0, life_state='TRAVELING';" >/dev/null
env MAX_TICKS=1 TICK_MS=20 MOCK_HOUR=14 MOCK_WEATHER=clear ROUTING_OFFLINE=1 SUGGEST_OFFLINE=1 \
  PHOTO_OFFLINE=1 VOICE_LIMIT=0 DIALOGUE_OFFLINE=1 \
  npm run -s worker >/tmp/elango-e2e-cast2.log 2>&1 || { cat /tmp/elango-e2e-cast2.log; fail "cast tick 2 crashed"; }

DISTINCT="$(psql "SELECT count(DISTINCT bot_id) FROM tick_event;")"
ENC="$(psql "SELECT count(*) FROM tick_event WHERE kind='encounter' AND jsonb_array_length(participants)=2;")"
ENCLINE="$(psql "SELECT count(*) FROM tick_event WHERE kind='encounter' AND length(act->>'storyTemplate')>0;")"
BONDSUM1="$(psql "SELECT coalesce(round(sum(bond)::numeric,3),0) FROM bot_relationship;")"
MAXHOT="$(psql "SELECT coalesce(max(hot_ms),0) FROM tick_event;")"

[ "$DISTINCT" -ge 2 ]   || fail "expected ≥2 bots ticking (got $DISTINCT)"
[ "$ENC" -ge 1 ]        || fail "no bot-to-bot encounter recorded"
[ "$ENCLINE" -ge 1 ]    || fail "encounter has no instant line (graceful degrade broken)"
[ "$BONDSUM0" != "$BONDSUM1" ] || fail "relationship bonds did not change on meeting ($BONDSUM0)"
[ "$MAXHOT" -lt 200 ]   || fail "hot path blew the budget with a cast: ${MAXHOT}ms"
pass "cast OK — $DISTINCT bots, $ENC encounters, ambient event fired, bonds $BONDSUM0→$BONDSUM1, hot ${MAXHOT}ms"

say "Phase 15 — /api/state serves the whole cast"
curl -s "${BASE}/api/state" | node -e '
  const r = JSON.parse(require("fs").readFileSync(0,"utf8"));
  if (!Array.isArray(r.bots) || r.bots.length < 3)            { console.error("cast registry missing"); process.exit(1); }
  if (!Array.isArray(r.states) || r.states.length < 3)        { console.error("per-bot states missing"); process.exit(1); }
  if (!Array.isArray(r.relationships) || !r.relationships.length) { console.error("relationships missing"); process.exit(1); }
  const enc = (r.events||[]).find((e)=>e.kind==="encounter");
  if (!enc || !Array.isArray(enc.participants))               { console.error("no encounter in feed"); process.exit(1); }
  console.log(`  ${r.bots.length} bots, ${r.relationships.length} relationships, encounter in feed`);
' || fail "Phase 15 cast API check failed"
pass "Phase 15 unified world OK"

# ========================================================================
# PHASE 16 — a worldwide stage: global cities, director moods, messages, newcomers
# ========================================================================
say "Phase 16 — the world is global (cities span continents)"
curl -s "${BASE}/api/route" | node -e '
  const r = JSON.parse(require("fs").readFileSync(0,"utf8"));
  const names = new Set((r.cities||[]).map((c)=>c.name));
  for (const w of ["Tokyo","Paris","New York"])
    if (!names.has(w)) { console.error("missing world city:", w); process.exit(1); }
  console.log(`  ${r.cities.length} cities worldwide incl. Tokyo, Paris, New York`);
' || fail "Phase 16 global-cities check failed"
pass "Phase 16 global world OK"

say "Phase 16 — director mood, a remote message, and a sponsored newcomer"
docker compose exec -T db psql -U elango -d elango -c \
  "DELETE FROM bot_relationship; DELETE FROM scenario; DELETE FROM encounter_state; DELETE FROM bot; DELETE FROM world_state; TRUNCATE tick_event RESTART IDENTITY; DELETE FROM world_clock;" >/dev/null
npm run -s db:seed-cast -- --count 3 --seed 1 >/dev/null 2>&1 || fail "seed-cast failed"
BOTS0="$(psql "SELECT count(*) FROM bot;")"
# one world tick: force a newcomer + force correspondence between far-apart kin (offline bodies)
env MAX_TICKS=1 TICK_MS=20 MOCK_HOUR=12 MOCK_WEATHER=clear ROUTING_OFFLINE=1 SUGGEST_OFFLINE=1 PHOTO_OFFLINE=1 \
  VOICE_LIMIT=0 DIALOGUE_OFFLINE=1 CORRESPOND_OFFLINE=1 CORRESPOND_EVERY=1 CORRESPOND_KM=100 MOCK_SPAWN=1 \
  npm run -s worker >/tmp/elango-e2e-p16.log 2>&1 || { cat /tmp/elango-e2e-p16.log; fail "Phase 16 worker crashed"; }
BOTS1="$(psql "SELECT count(*) FROM bot;")"
MSGS="$(psql "SELECT count(*) FROM tick_event WHERE kind='message' AND jsonb_array_length(participants)=2;")"
MOOD="$(psql "SELECT mood FROM world_clock;")"
[ "$BOTS1" -gt "$BOTS0" ] || fail "director did not sponsor a newcomer ($BOTS0→$BOTS1)"
[ "$MSGS" -ge 1 ]         || fail "no remote message was sent between distant bots"
[ -n "$MOOD" ]            || fail "director has no mood"
curl -s "${BASE}/api/state" | node -e '
  const r = JSON.parse(require("fs").readFileSync(0,"utf8"));
  if (!r.director || !r.director.mood) { console.error("no director mood in /api/state"); process.exit(1); }
' || fail "Phase 16 director-mood API check failed"
pass "Phase 16 OK — director feeling '$MOOD', newcomer joined ($BOTS0→$BOTS1), $MSGS message(s) across the world"

# ========================================================================
# PHASE 17 — a human-like life: lingering stays, a real economy, varied transport
# ========================================================================
say "Phase 17 — bots linger, earn & spend, and choose how to travel"
docker compose exec -T db psql -U elango -d elango -c \
  "DELETE FROM bot_relationship; DELETE FROM scenario; DELETE FROM encounter_state; DELETE FROM bot; DELETE FROM world_state; DELETE FROM place_affinity; TRUNCATE tick_event RESTART IDENTITY; DELETE FROM world_clock;" >/dev/null
npm run -s db:seed-cast -- --count 4 --seed 3 >/dev/null 2>&1 || fail "Phase 17 seed-cast failed"
# a longer burst WITH real dwell (override the global dwell=0) so a visit is a real stay
env MAX_TICKS=30 TICK_MS=15 MOCK_HOUR=10 MOCK_WEATHER=clear ROUTING_OFFLINE=1 SUGGEST_OFFLINE=1 PHOTO_OFFLINE=1 \
  VOICE_LIMIT=0 DIALOGUE_OFFLINE=1 CORRESPOND_OFFLINE=1 WORLD_MIN_PER_TICK=240 \
  SETTLE_DAYS=0.5 EXPLORE_DAYS=1 REST_DAYS=0.5 WORK_DAYS=1 \
  npm run -s worker >/tmp/elango-e2e-p17.log 2>&1 || { cat /tmp/elango-e2e-p17.log; fail "Phase 17 worker crashed"; }

# bots are living stays, not zooming through (at least one is mid-stay at the end)
DWELL="$(psql "SELECT count(*) FROM world_state WHERE life_state IN ('SETTLING','EXPLORING','RESTING','WORKING','DECIDING');")"
[ "$DWELL" -ge 1 ] || fail "no bot is living a stay — everyone is still zooming"
# the economy moved money around (the flat seed wallet diverged across the cast)
WALLETS="$(psql "SELECT count(DISTINCT round(wallet::numeric,0)) FROM world_state;")"
[ "$WALLETS" -ge 2 ] || fail "wallets never changed — the economy is dead"
# someone worked their trade at some point (a working life-state or a 'working' tick)
WORKED="$(psql "SELECT count(*) FROM tick_event WHERE decide->>'intent'='working';")"
MODES="$(psql "SELECT count(DISTINCT current_mode) FROM world_state;")"
MAXHOT="$(psql "SELECT coalesce(max(hot_ms),0) FROM tick_event;")"
[ "$MAXHOT" -lt 200 ] || fail "hot path blew the budget under the life FSM: ${MAXHOT}ms"
pass "Phase 17 OK — $DWELL bots mid-stay, $WALLETS distinct wallets, $WORKED working ticks, $MODES transport modes, hot ${MAXHOT}ms"

# restore single-bot state so a re-run / downstream tooling sees a clean Elango world
docker compose exec -T db psql -U elango -d elango -c \
  "DELETE FROM bot_relationship; DELETE FROM scenario; DELETE FROM encounter_state; DELETE FROM bot; DELETE FROM world_state WHERE bot_id<>'elango'; DELETE FROM place_affinity; DELETE FROM world_clock;" >/dev/null

say "ALL E2E CHECKS PASSED"
