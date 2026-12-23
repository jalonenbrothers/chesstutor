#!/usr/bin/env bash
# Smoke tests for the development-gated AI tutor endpoint.
# Usage: scripts/tutor-smoke.sh
# Requires php (built-in server) and curl. Does not need an OpenRouter key.
set -u

PORT="${TUTOR_SMOKE_PORT:-8099}"
BASE="http://127.0.0.1:${PORT}"
PASS=0
FAIL=0

# Every invocation owns a private, writable quota directory: the state files
# (anonymous sessions, quota buckets, in-flight slots) must never be shared
# with another smoke run. This is the CI failure mode seen on 2026-12-22 —
# the Docker smoke (running as root inside the bind mount) left root-owned
# quota files in the checkout that the later host runner could not modify,
# silently flipping admission decisions. A fresh directory + trap cleanup
# keeps both runs hermetic and leaves nothing behind in the checkout.
SMOKE_QUOTA_DIR=$(mktemp -d "${TMPDIR:-/tmp}/chesstutor-smoke-quota.XXXXXX")
export CHESSTUTOR_QUOTA_DIR="$SMOKE_QUOTA_DIR"

cleanup() {
  local exit_code=$?
  stop_server 2>/dev/null
  rm -rf "$SMOKE_QUOTA_DIR" "$SMOKE_QUOTA_DIR"-*
  return $exit_code
}
trap cleanup EXIT

start_server() {
  # OPENROUTER_DISABLED=1 forces the offline setup path: with a real key in
  # config/config.php or config/.env the dev-gate check below would otherwise
  # make billable OpenRouter calls from the test suite. (Empty key env vars
  # deliberately do NOT work for this: docker-style empty defaults must keep
  # falling through to the config files.)
  OPENROUTER_DISABLED=1 COACH_SESSION_PER_MINUTE="${COACH_SESSION_PER_MINUTE:-500}" COACH_IP_PER_MINUTE="${COACH_IP_PER_MINUTE:-500}" APP_ENV="$1" php -S "127.0.0.1:${PORT}" -t public >/dev/null 2>&1 &
  SERVER_PID=$!
  for _ in $(seq 1 50); do
    curl -s -o /dev/null "$BASE/" && break
    sleep 0.1
  done
}

stop_server() {
  kill "$SERVER_PID" 2>/dev/null
  wait "$SERVER_PID" 2>/dev/null
}

expect() {
  local label=$1 expected=$2; shift 2
  local status
  status=$(curl -s -o /dev/null -w '%{http_code}' "$@")
  if [ "$status" = "$expected" ]; then
    PASS=$((PASS + 1)); echo "  ok   $label -> $status"
  else
    FAIL=$((FAIL + 1)); echo "  FAIL $label -> got $status, want $expected"
  fi
}

# expect_status_body LABEL EXPECTED_STATUS NEEDLE curl-args...
#   additionally requires the response body to contain NEEDLE.
expect_body() {
  local label=$1 expected=$2 needle=$3; shift 3
  local status body
  body=$(mktemp)
  status=$(curl -s -o "$body" -w '%{http_code}' "$@")
  if [ "$status" = "$expected" ] && grep -qF -- "$needle" "$body"; then
    PASS=$((PASS + 1)); echo "  ok   $label -> $status"
  else
    FAIL=$((FAIL + 1)); echo "  FAIL $label -> got $status"
    head -c 200 "$body"; echo
  fi
  rm -f "$body"
}

echo "== development mode =="
start_server development

VALID_BODY='{"fen":"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1","last_move":"","question":"What should a beginner practise?"}'

expect "valid legacy request answers the non-billable deprecation message" 200 \
  -X POST -H 'Content-Type: application/json' -d "$VALID_BODY" "$BASE/api/tutor.php"
expect "GET is rejected with 405" 405 "$BASE/api/tutor.php"
expect "malformed JSON is rejected" 400 \
  -X POST -H 'Content-Type: application/json' -d '{"fen":' "$BASE/api/tutor.php"
expect "JSON array instead of object is rejected" 400 \
  -X POST -H 'Content-Type: application/json' -d '[]' "$BASE/api/tutor.php"
expect "missing fen field is rejected" 422 \
  -X POST -H 'Content-Type: application/json' -d '{"question":"hi"}' "$BASE/api/tutor.php"
expect "NON-string fen (array) is rejected" 422 \
  -X POST -H 'Content-Type: application/json' -d '{"fen":["a"],"question":"hi"}' "$BASE/api/tutor.php"
expect "structurally invalid FEN is rejected" 422 \
  -X POST -H 'Content-Type: application/json' -d '{"fen":"8/8 w - - 0 1","question":"hi"}' "$BASE/api/tutor.php"
expect "oversized body is rejected" 413 \
  -X POST -H 'Content-Type: application/json' -d "$(printf '{"fen":"%s","question":"x"}' "$(head -c 4500 /dev/zero | tr '\0' 'p')")" "$BASE/api/tutor.php"
expect "empty question is rejected" 422 \
  -X POST -H 'Content-Type: application/json' -d '{"fen":"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1","last_move":"","question":"   "}' "$BASE/api/tutor.php"

echo "-- coach.php (M4.1 context endpoint) --"

# Minimal valid M4.0 teaching context as built by public/js/tutor/TeachingContext.js.
VALID_CONTEXT='{"context":{"schema_version":1,"context_id":"ctx-start-0123abcd","fen":"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1","mode":"practice","lesson_id":null,"level":"beginner","intent":"question","question":"What should I think about?","facts":[],"advisory_moves":[]}}'

expect "coach: valid context with no API key answers offline setup message -> 200" 200 \
  -X POST -H 'Content-Type: application/json' -d "$VALID_CONTEXT" "$BASE/api/coach.php"
expect "coach: GET is rejected with 405 -> 405" 405 "$BASE/api/coach.php"
expect "coach: malformed JSON is rejected" 400 \
  -X POST -H 'Content-Type: application/json' -d '{"context":' "$BASE/api/coach.php"
expect "coach: missing context envelope is rejected" 422 \
  -X POST -H 'Content-Type: application/json' -d '{"fen":"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1","question":"hi"}' "$BASE/api/coach.php"
expect "coach: unsupported schema_version is rejected as safe JSON (setup path)" 400 \
  -X POST -H 'Content-Type: application/json' -d '{"context":{"schema_version":99,"context_id":"ctx-start-0123abcd","fen":"x","mode":"practice","level":"beginner","intent":"question","question":"What?"}}' "$BASE/api/coach.php"
expect "coach: malformed FEN inside the context is rejected" 400 \
  -X POST -H 'Content-Type: application/json' -d '{"context":{"schema_version":1,"context_id":"ctx-start-0123abcd","fen":"not a fen","mode":"practice","level":"beginner","intent":"question","question":"What?"}}' "$BASE/api/coach.php"

# Cross-language fixtures: the exact request bodies the real browser module
# public/js/tutor/TeachingContext.js builds (regenerate with
# node scripts/generate-context-fixture.mjs). Each must be accepted via the
# no-key setup branch and echo its own context id.
for fixture in tests/fixtures/coach-context/*.json; do
  fixture_id=$(php -r '$c = json_decode(file_get_contents($argv[1]), true); echo $c["context"]["context_id"];' "$fixture")
  expect_body "coach: browser fixture $(basename "$fixture") accepted with matching context id" 200 "$fixture_id" \
    -X POST -H 'Content-Type: application/json' --data-binary "@$fixture" "$BASE/api/coach.php"
done

stop_server

echo "== configured (dummy) key + offline test transport =="
# P0-A regression coverage without any network dependency: the dev-only
# CHESSTUTOR_TEST_TRANSPORT seam replaces the cURL transport with the
# in-repo fake, so a configured key reaches the provider boundary fully
# offline and deterministically (mode "ai", rendered from validated ids).
start_dummy_key_server() {
  CHESSTUTOR_TEST_TRANSPORT="$(pwd)/tests/fixtures/fake-openrouter-transport.php" \
  OPENROUTER_API_KEY='sk-or-dummy-key-for-tests' OPENROUTER_MODEL='dummy/model' \
    COACH_SESSION_PER_MINUTE=500 COACH_IP_PER_MINUTE=500 APP_ENV=development php -S "127.0.0.1:${PORT}" -t public >/dev/null 2>&1 &
  SERVER_PID=$!
  for _ in $(seq 1 50); do
    curl -s -o /dev/null "$BASE/" && break
    sleep 0.1
  done
}

start_dummy_key_server
expect_body "coach: configured key reaches the provider boundary offline and answers via validated ids (mode ai)" 200 '"mode":"ai"' \
  -X POST -H 'Content-Type: application/json' --data-binary "@tests/fixtures/coach-context/practice-no-engine.json" "$BASE/api/coach.php"
expect_body "coach: offline fake renders the requested position's own facts (never a stale template)" 200 'White to move.' \
  -X POST -H 'Content-Type: application/json' --data-binary "@tests/fixtures/coach-context/practice-no-engine.json" "$BASE/api/coach.php"
expect_body "coach: engine-line context renders its advisory move through the validated id" 200 'One possible move to consider is' \
  -X POST -H 'Content-Type: application/json' --data-binary "@tests/fixtures/coach-context/lesson-with-engine-metadata.json" "$BASE/api/coach.php"
# Negative proof (M4.3.2.1 P1-C): even with a DUMMY KEY fully configured the
# retired legacy tutor route must answer the non-billable deprecation copy,
# never "ai" — the route has no provider client to spend money with.
expect_body "legacy: the retired tutor route never reaches a provider even with a configured key" 200 'retired its direct AI calls' \
  -X POST -H 'Content-Type: application/json' -d "$VALID_BODY" "$BASE/api/tutor.php"
stop_server

echo "== coach spending budgets (M4.3.2) =="
# Configured key + offline transport, so every admission below reaches a
# REAL reservation decision with zero network calls: the global daily
# request cap, the worst-case token cap, and fail-closed budget config.
# Each scene gets a fresh governance store (the daily budget is global,
# so later scenes must not inherit earlier spending).
start_budget_server() {
  local quota="$1"; shift
  if [ "${COACH_GLOBAL_DAILY_REQUESTS:-}" = "" ] || [ "${COACH_GLOBAL_DAILY_TOKENS:-}" = "" ]; then
    FAIL=$((FAIL + 1)); echo "  FAIL budget: start_budget_server requires explicit request/token caps"
    return
  fi
  CHESSTUTOR_QUOTA_DIR="$quota" \
  CHESSTUTOR_TEST_TRANSPORT="$(pwd)/tests/fixtures/fake-openrouter-transport.php" \
  OPENROUTER_API_KEY='sk-or-dummy-key-for-tests' OPENROUTER_MODEL='dummy/model' \
    COACH_SESSION_PER_MINUTE=500 COACH_SESSION_PER_DAY=500 COACH_IP_PER_MINUTE=500 \
    APP_ENV=development php -S "127.0.0.1:${PORT}" -t public >/dev/null 2>&1 &
  SERVER_PID=$!
  for _ in $(seq 1 50); do
    curl -s -o /dev/null "$BASE/" && break
    sleep 0.1
  done
}
COACH_GLOBAL_DAILY_REQUESTS=2 COACH_GLOBAL_DAILY_TOKENS=100000 start_budget_server "${SMOKE_QUOTA_DIR}-budget-reqcap"
expect_body "budget: a reserved admission answers through the offline provider boundary" 200 'White to move.' \
  -X POST -H 'Content-Type: application/json' --data-binary "@tests/fixtures/coach-context/practice-no-engine.json" "$BASE/api/coach.php"
expect_body "budget: the second daily request still fits the exact cap" 200 'White to move.' \
  -X POST -H 'Content-Type: application/json' --data-binary "@tests/fixtures/coach-context/practice-no-engine.json" "$BASE/api/coach.php"
expect_body "budget: the daily request cap denies as a safe, distinguishable 429" 429 'as many questions as it may today' \
  -X POST -H 'Content-Type: application/json' --data-binary "@tests/fixtures/coach-context/practice-no-engine.json" "$BASE/api/coach.php"
stop_server
COACH_GLOBAL_DAILY_REQUESTS=500 COACH_GLOBAL_DAILY_TOKENS=100 start_budget_server "${SMOKE_QUOTA_DIR}-budget-tokcap"
expect_body "budget: a worst-case reservation above the daily token cap denies before any provider call" 429 'AI thinking time' \
  -X POST -H 'Content-Type: application/json' --data-binary "@tests/fixtures/coach-context/practice-no-engine.json" "$BASE/api/coach.php"
stop_server
COACH_GLOBAL_DAILY_REQUESTS=banana COACH_GLOBAL_DAILY_TOKENS=500000 start_budget_server "${SMOKE_QUOTA_DIR}-budget-invalid"
expect "budget: an invalid budget override fails closed instead of guessing" 500 \
  -X POST -H 'Content-Type: application/json' --data-binary "@tests/fixtures/coach-context/practice-no-engine.json" "$BASE/api/coach.php"
stop_server

echo "== coach governance (M4.3.1) =="
# Anonymous admission, origin policy and rate limits with a low per-session
# minute cap, exercised through the real endpoint with a cookie jar.
COACH_SESSION_PER_MINUTE=2 COACH_IP_PER_MINUTE=50 APP_ENV=development php -S "127.0.0.1:${PORT}" -t public >/dev/null 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 50); do
  curl -s -o /dev/null "$BASE/" && break
  sleep 0.1
done

JAR=$(mktemp)
expect_body "governance: first request in a fresh session is admitted" 200 'White to move.' \
  -c "$JAR" -b "$JAR" -X POST -H 'Content-Type: application/json' \
  --data-binary "@tests/fixtures/coach-context/practice-no-engine.json" "$BASE/api/coach.php"
expect_body "governance: second request in the same session still fits" 200 'White to move.' \
  -c "$JAR" -b "$JAR" -X POST -H 'Content-Type: application/json' \
  --data-binary "@tests/fixtures/coach-context/practice-no-engine.json" "$BASE/api/coach.php"
expect_body "governance: the per-session minute cap answers 429 with a safe envelope" 429 'short breather' \
  -c "$JAR" -b "$JAR" -X POST -H 'Content-Type: application/json' \
  --data-binary "@tests/fixtures/coach-context/practice-no-engine.json" "$BASE/api/coach.php"
status=$(curl -s -o /dev/null -w '%{http_code}' -c "$JAR" -b "$JAR" -X POST -H 'Content-Type: application/json' \
  --data-binary "@tests/fixtures/coach-context/practice-no-engine.json" "$BASE/api/coach.php")
if [ "$status" = "429" ]; then
  PASS=$((PASS + 1)); echo "  ok   governance: quota denial repeats deterministically -> $status"
else
  FAIL=$((FAIL + 1)); echo "  FAIL governance: quota denial repeats deterministically -> got $status"
fi
retry_after=$(curl -s -D - -o /dev/null -b "$JAR" -X POST -H 'Content-Type: application/json' \
  --data-binary "@tests/fixtures/coach-context/practice-no-engine.json" "$BASE/api/coach.php" | tr -d '\r' | grep -i '^Retry-After:' | cut -d' ' -f2)
if [ -n "$retry_after" ] && [ "$retry_after" -ge 1 ] && [ "$retry_after" -le 60 ] 2>/dev/null; then
  PASS=$((PASS + 1)); echo "  ok   governance: Retry-After header is bounded -> ${retry_after}s"
else
  FAIL=$((FAIL + 1)); echo "  FAIL governance: Retry-After header missing or unbounded"
fi
FRESH_JAR=$(mktemp)
expect_body "governance: a fresh session id gets a fresh bucket" 200 'White to move.' \
  -c "$FRESH_JAR" -b "$FRESH_JAR" -X POST -H 'Content-Type: application/json' \
  --data-binary "@tests/fixtures/coach-context/practice-no-engine.json" "$BASE/api/coach.php"
expect "governance: a foreign Origin is rejected before any session or quota work" 403 \
  -X POST -H 'Content-Type: application/json' -H "Origin: https://evil.example" \
  --data-binary "@tests/fixtures/coach-context/practice-no-engine.json" "$BASE/api/coach.php"
rm -f "$JAR" "$FRESH_JAR"
stop_server

echo "== coach session identity (M4.3.1.1 P1-B) =="
# Anonymous sessions are HMAC-signed, expiring server tokens: a fresh visitor
# is issued one, a valid token is kept, invalid/forged cookies are reissued,
# and the per-day cap reports an honest (day-bounded) Retry-After.
COACH_SESSION_PER_MINUTE=500 COACH_SESSION_PER_DAY=2 COACH_IP_PER_MINUTE=500 APP_ENV=development php -S "127.0.0.1:${PORT}" -t public >/dev/null 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 50); do
  curl -s -o /dev/null "$BASE/" && break
  sleep 0.1
done

SIGNED_TOKEN_RE='ctcoach=[0-9a-f]{64}\.[0-9]{1,12}\.[0-9a-f]{64}'
JAR=$(mktemp)
HEADERS=$(mktemp)
BODY=$(mktemp)
coach_post() {
  curl -s -D "$HEADERS" -o "$BODY" -w '%{http_code}' "$@" "$BASE/api/coach.php"
}

status=$(coach_post -c "$JAR" -b "$JAR" -X POST -H 'Content-Type: application/json' \
  --data-binary "@tests/fixtures/coach-context/practice-no-engine.json")
if [ "$status" = "200" ] && grep -qiE "^Set-Cookie: ${SIGNED_TOKEN_RE}" "$HEADERS"; then
  PASS=$((PASS + 1)); echo "  ok   session: fresh visitor is issued a signed expiring token"
else
  FAIL=$((FAIL + 1)); echo "  FAIL session: fresh visitor must be issued a signed expiring token -> $status"
fi
status=$(coach_post -c "$JAR" -b "$JAR" -X POST -H 'Content-Type: application/json' \
  --data-binary "@tests/fixtures/coach-context/practice-no-engine.json")
if [ "$status" = "200" ] && ! grep -qi '^Set-Cookie:' "$HEADERS"; then
  PASS=$((PASS + 1)); echo "  ok   session: a verified token is kept, not rotated"
else
  FAIL=$((FAIL + 1)); echo "  FAIL session: a verified token must not be rotated -> $status"
fi
status=$(coach_post -c "$JAR" -b "$JAR" -X POST -H 'Content-Type: application/json' \
  --data-binary "@tests/fixtures/coach-context/practice-no-engine.json")
day_retry=$(tr -d '\r' < "$HEADERS" | grep -i '^Retry-After:' | cut -d' ' -f2)
if [ "$status" = "429" ] && grep -qiF 'tomorrow' "$BODY" \
  && [ -n "$day_retry" ] && [ "$day_retry" -gt 60 ] 2>/dev/null; then
  PASS=$((PASS + 1)); echo "  ok   session: per-day cap denies with an honest day-bounded retry -> ${day_retry}s"
else
  FAIL=$((FAIL + 1)); echo "  FAIL session: per-day cap must answer 429 with a day-bounded Retry-After (got $status / ${day_retry}s)"
fi
FORGED=$(printf 'a%.0s' $(seq 1 64))
status=$(coach_post -X POST -H 'Content-Type: application/json' -H "Cookie: ctcoach=${FORGED}" \
  --data-binary "@tests/fixtures/coach-context/practice-no-engine.json")
if [ "$status" = "200" ] && grep -qiE "^Set-Cookie: ${SIGNED_TOKEN_RE}" "$HEADERS" \
  && ! grep -qi "ctcoach=${FORGED}" "$HEADERS"; then
  PASS=$((PASS + 1)); echo "  ok   session: a forged well-shaped cookie is replaced by a server-issued token"
else
  FAIL=$((FAIL + 1)); echo "  FAIL session: forged cookie must never become a quota identity -> $status"
fi
status=$(coach_post -X POST -H 'Content-Type: application/json' -H 'Cookie: ctcoach=zz.invalid.token' \
  --data-binary "@tests/fixtures/coach-context/practice-no-engine.json")
if [ "$status" = "200" ] && grep -qiE "^Set-Cookie: ${SIGNED_TOKEN_RE}" "$HEADERS"; then
  PASS=$((PASS + 1)); echo "  ok   session: a malformed cookie is reissued, never honoured"
else
  FAIL=$((FAIL + 1)); echo "  FAIL session: malformed cookie must be reissued -> $status"
fi
rm -f "$JAR" "$HEADERS" "$BODY"
stop_server

echo "== proxy origin (M4.3.1.1 P0-A) =="
# Apache answers plain HTTP behind the TLS-terminating Traefik front door:
# with the public origin configured, HTTPS browser origins pass and the
# session cookie is Secure; downgrades and foreign hosts stay 403.
CHESSTUTOR_PUBLIC_ORIGIN=https://chesstutorstarter.test COACH_SESSION_PER_MINUTE=500 COACH_IP_PER_MINUTE=500 APP_ENV=development php -S "127.0.0.1:${PORT}" -t public >/dev/null 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 50); do
  curl -s -o /dev/null "$BASE/" && break
  sleep 0.1
done
HEADERS=$(mktemp)
status=$(curl -s -D "$HEADERS" -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' \
  -H 'Origin: https://chesstutorstarter.test' \
  --data-binary "@tests/fixtures/coach-context/practice-no-engine.json" "$BASE/api/coach.php")
if [ "$status" = "200" ] && grep -qiE '^Set-Cookie: ctcoach=.*; Secure' "$HEADERS"; then
  PASS=$((PASS + 1)); echo "  ok   proxy: HTTPS origin admitted on the plain-HTTP backend with a Secure cookie"
else
  FAIL=$((FAIL + 1)); echo "  FAIL proxy: HTTPS origin must be admitted behind the proxy -> $status"
fi
status=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' \
  -H 'Origin: http://chesstutorstarter.test' \
  --data-binary "@tests/fixtures/coach-context/practice-no-engine.json" "$BASE/api/coach.php")
if [ "$status" = "403" ]; then
  PASS=$((PASS + 1)); echo "  ok   proxy: a scheme downgrade origin stays rejected"
else
  FAIL=$((FAIL + 1)); echo "  FAIL proxy: scheme downgrade origin must be rejected -> $status"
fi
rm -f "$HEADERS"
stop_server

echo "== coach storage failure fails closed (M4.3.1.1 P1-C) =="
# Point the governance store at an impossible path (a regular file as its
# parent directory): admission must deny with a safe 503 JSON envelope —
# never fabricated counters, never a provider call.
BLOCKER=$(mktemp)
CHESSTUTOR_QUOTA_DIR="${BLOCKER}/quota" COACH_SESSION_PER_MINUTE=500 COACH_IP_PER_MINUTE=500 APP_ENV=development php -S "127.0.0.1:${PORT}" -t public >/dev/null 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 50); do
  curl -s -o /dev/null "$BASE/" && break
  sleep 0.1
done
expect_body "storage: an unusable quota store denies with a safe 503 envelope" 503 'resting for a moment' \
  -X POST -H 'Content-Type: application/json' \
  --data-binary "@tests/fixtures/coach-context/practice-no-engine.json" "$BASE/api/coach.php"
rm -f "$BLOCKER"
stop_server

COACH_SESSION_PER_MINUTE=500 COACH_IP_PER_MINUTE=500 start_server production
expect "billable endpoint is denied outside development" 403 \
  -X POST -H 'Content-Type: application/json' -d "$VALID_BODY" "$BASE/api/tutor.php"
expect "coach: billable coach endpoint is denied outside development" 403 \
  -X POST -H 'Content-Type: application/json' -d "$VALID_CONTEXT" "$BASE/api/coach.php"
stop_server

echo
echo "tutor smoke: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
