#!/usr/bin/env bash
# Smoke tests for the development-gated AI tutor endpoint.
# Usage: scripts/tutor-smoke.sh
# Requires php (built-in server) and curl. Does not need an OpenRouter key.
set -u

PORT="${TUTOR_SMOKE_PORT:-8099}"
BASE="http://127.0.0.1:${PORT}"
PASS=0
FAIL=0

start_server() {
  # OPENROUTER_DISABLED=1 forces the offline setup path: with a real key in
  # config/config.php or config/.env the dev-gate check below would otherwise
  # make billable OpenRouter calls from the test suite. (Empty key env vars
  # deliberately do NOT work for this: docker-style empty defaults must keep
  # falling through to the config files.)
  OPENROUTER_DISABLED=1 APP_ENV="$1" php -S "127.0.0.1:${PORT}" -t public >/dev/null 2>&1 &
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

echo "== development mode =="
start_server development
trap stop_server EXIT

VALID_BODY='{"fen":"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1","last_move":"","question":"What should a beginner practise?"}'

expect "valid request with no API key answers offline setup message" 200 \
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

stop_server
trap - EXIT

echo "== production mode =="
start_server production
trap stop_server EXIT
expect "billable endpoint is denied outside development" 403 \
  -X POST -H 'Content-Type: application/json' -d "$VALID_BODY" "$BASE/api/tutor.php"
expect "coach: billable coach endpoint is denied outside development" 403 \
  -X POST -H 'Content-Type: application/json' -d "$VALID_CONTEXT" "$BASE/api/coach.php"
stop_server
trap - EXIT

echo
echo "tutor smoke: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
