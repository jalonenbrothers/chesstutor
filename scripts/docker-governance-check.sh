#!/usr/bin/env bash
# M4.3.2.1 P1-A governance-persistence check (Docker).
#
# Proves, against the real shipped image, that the compose governance volume
# keeps BOTH the daily budget ledger and the anonymous session signing
# secret across a full container DELETE + recreate (not just restart):
#   - container A: two coach requests exhaust COACH_GLOBAL_DAILY_REQUESTS=2;
#     the third is denied 429 with the daily-request-cap copy;
#   - container A is removed entirely (docker rm -f) with the volume kept;
#   - container B (same image, same volume): the replayed cookie is still
#     honoured (no Set-Cookie re-issue) and the budget denial repeats 429 —
#     the daily budget did NOT reset inside the same day.
# Losing a store silently resetting spend is the exact M4.3.2.1 review risk
# this script pins. Requires: docker, curl. No network calls to OpenRouter:
# the in-repo fake transport seam answers offline.
set -u

PORT="${GOVERNANCE_CHECK_PORT:-8095}"
BASE="http://127.0.0.1:${PORT}"
IMAGE="${1:-chesstutor-test}"
VOLUME="chesstutor-gov-check-$$"
CONTAINER="chesstutor-gov-check-$$"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
FIXTURE="$SCRIPT_DIR/../tests/fixtures/coach-context/practice-no-engine.json"
PASS=0
FAIL=0
CID=""

ok()   { PASS=$((PASS + 1)); echo "  ok   $1"; }
fail() { FAIL=$((FAIL + 1)); echo "  FAIL $1"; }

cleanup() {
  [ -n "$CID" ] && docker rm -f "$CID" >/dev/null 2>&1
  [ -n "$VOLUME" ] && docker volume rm "$VOLUME" >/dev/null 2>&1
  return 0
}
trap cleanup EXIT

docker volume create "$VOLUME" >/dev/null || { echo "cannot create volume"; exit 1; }

start_container() { # start_container SUFFIX (distinct: docker frees names asynchronously)
  CONTAINER="chesstutor-gov-check-$$-$1"
  docker run -d --name "$CONTAINER" \
    -p "127.0.0.1:${PORT}:80" \
    -v "$SCRIPT_DIR/..:/var/www/html" \
    -v "$VOLUME:/var/tmp/chesstutor-quota" \
    -e APP_ENV=development \
    -e CHESSTUTOR_QUOTA_DIR=/var/tmp/chesstutor-quota \
    -e COACH_SESSION_PER_MINUTE=500 -e COACH_SESSION_PER_DAY=500 -e COACH_IP_PER_MINUTE=500 \
    -e COACH_GLOBAL_DAILY_REQUESTS=2 -e COACH_GLOBAL_DAILY_TOKENS=100000 \
    -e COACH_WORST_CASE_TOKENS=12288 \
    -e OPENROUTER_API_KEY='sk-or-dummy-key-for-tests' -e OPENROUTER_MODEL='dummy/model' \
    -e CHESSTUTOR_TEST_TRANSPORT=/var/www/html/tests/fixtures/fake-openrouter-transport.php \
    "$IMAGE" >/dev/null || { echo "cannot start container"; exit 1; }
  docker logs "$CONTAINER" >/dev/null 2>&1 || { echo "container exited immediately"; exit 1; }
  CID="$CONTAINER"
  for _ in $(seq 1 60); do
    curl -s -o /dev/null "$BASE/" && return 0
    sleep 0.25
  done
  echo "container did not become ready"; exit 1
}

request() { # request JAR -> "status body"
  curl -s -o /dev/null -w '%{http_code}' -c "$1" -b "$1" -X POST \
    -H 'Content-Type: application/json' --data-binary "@$FIXTURE" "$BASE/api/coach.php"
}

start_container A
JAR=$(mktemp)

status=$(request "$JAR")
[ "$status" = "200" ] && ok "container A: first budgeted request admitted (volume writable by the PHP worker)" \
  || fail "container A: first request must admit -> got $status"
status=$(request "$JAR")
[ "$status" = "200" ] && ok "container A: second request fits the exact daily cap" \
  || fail "container A: second request must admit -> got $status"
DENIAL_BODY=$(mktemp)
status=$(curl -s -o "$DENIAL_BODY" -w '%{http_code}' -c "$JAR" -b "$JAR" -X POST \
  -H 'Content-Type: application/json' --data-binary "@$FIXTURE" "$BASE/api/coach.php")
if [ "$status" = "429" ] && grep -qF 'as many questions as it may today' "$DENIAL_BODY"; then
  ok "container A: the daily request cap denies 429"
else
  fail "container A: daily cap must deny 429 -> got $status"
fi

# Full replacement: delete the container (volume retained), recreate it.
docker rm -f "$CID" >/dev/null
CID=""
start_container B

RECREATED_HEADERS=$(mktemp)
RECREATED_BODY=$(mktemp)
status=$(curl -s -D "$RECREATED_HEADERS" -o "$RECREATED_BODY" -w '%{http_code}' -c "$JAR" -b "$JAR" -X POST \
  -H 'Content-Type: application/json' --data-binary "@$FIXTURE" "$BASE/api/coach.php")
if [ "$status" = "429" ] && grep -qF 'as many questions as it may today' "$RECREATED_BODY"; then
  ok "container B: the exhausted daily budget DENIES again after full replacement"
else
  fail "container B: the daily budget must survive container replacement -> got $status"
fi
if grep -qi '^Set-Cookie:' "$RECREATED_HEADERS"; then
  fail "container B: the persisted session was re-issued (secret lost with the old container)"
else
  ok "container B: the signed session cookie is still honoured by the persisted secret"
fi

# The state files must belong to the PHP worker, never root, and never sit
# inside the source checkout.
OWNERS=$(docker exec "$CID" find /var/tmp/chesstutor-quota -type f -printf '%u\n' 2>/dev/null | sort -u)
if [ "$OWNERS" = "www-data" ]; then
  ok "governance files are owned by www-data, not root"
else
  fail "governance files must be owned by www-data -> got: ${OWNERS:-none}"
fi

rm -f "$JAR" "$DENIAL_BODY" "$RECREATED_HEADERS" "$RECREATED_BODY"
echo "governance persistence: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
