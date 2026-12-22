<?php
declare(strict_types=1);

/**
 * M4.3.1 governance tests: anonymous session admission, atomic quota
 * buckets, in-flight reservations and origin policy — all offline, with
 * injected clocks and temp stores, per docs/M4_3_THREAT_MODEL_AND_API_POLICY.md.
 */

require_once __DIR__ . '/../src/Tutor/CoachAccessPolicy.php';
require_once __DIR__ . '/../src/Tutor/QuotaStore.php';
require_once __DIR__ . '/../src/Tutor/RateLimiter.php';

function tempStore(): FileQuotaStore
{
    $dir = sys_get_temp_dir() . '/chesstutor-quota-test-' . bin2hex(random_bytes(4));
    return new FileQuotaStore($dir);
}

function limiter(QuotaStore $store, array $overrides = []): RateLimiter
{
    return new RateLimiter($store, $overrides + [
        'session_minute' => 3,
        'session_day' => 5,
        'ip_minute' => 4,
        'inflight' => 2
    ]);
}

t('quota buckets count atomically and roll over with the window', function () {
    $store = tempStore();
    $first = $store->increment('session_minute', 'abc', 60, 1000);
    check($first['count'] === 1, 'first increment counts one');
    $second = $store->increment('session_minute', 'abc', 60, 1010);
    check($second['count'] === 2, 'same window accumulates');
    $rolled = $store->increment('session_minute', 'abc', 60, 1070);
    check($rolled['count'] === 1, 'window rollover starts a fresh count');
    $other = $store->increment('session_minute', 'def', 60, 1000);
    check($other['count'] === 1, 'keys are isolated');
});

t('admission respects per-minute session and IP cohorts', function () {
    $store = tempStore();
    $limit = limiter($store);
    for ($i = 0; $i < 3; $i += 1) {
        $decision = $limit->admit('session-a', 'ip-1', 1000 + $i);
        check($decision['ok'] === true, "admission {$i}");
    }
    $denied = $limit->admit('session-a', 'ip-1', 1010);
    check($denied['ok'] === false, 'per-minute session quota is enforced');
    check($denied['retry_after'] > 0 && $denied['retry_after'] <= 60, 'bounded retry suggestion');
    // a different session on the same IP is still fine...
    check($limit->admit('session-b', 'ip-1', 1011)['ok'] === true, 'sessions are isolated');
    // ...until the IP cohort itself is exhausted
    $limit->admit('session-c', 'ip-1', 1012);
    $ipDenied = $limit->admit('session-d', 'ip-1', 1013);
    check($ipDenied['ok'] === false, 'IP cohort quota is enforced');
    // the window rolls: after the stale minute everything is admitted again
    check($limit->admit('session-a', 'ip-1', 1070)['ok'] === true, 'quota rollover admits again');
});

t('the per-day session cap is independent of the per-minute cap', function () {
    $store = tempStore();
    $limit = limiter($store);
    // Bursts of 2 per minute stay under the per-minute cap (3); the day cap
    // (5) must still deny once the accumulated count crosses it.
    $decisions = [];
    for ($admit = 0; $admit < 7; $admit += 1) {
        $decisions[] = $limit->admit('session-day', 'ip-day', $admit * 120)['ok'];
    }
    // admits 0..4 pass (day counts 1..5); admits 5,6 deny (counts 6,7)
    check(array_slice($decisions, 0, 5) === [true, true, true, true, true], 'under the day cap');
    check(array_slice($decisions, 5) === [false, false], 'per-day cap denies despite per-minute headroom');
});

t('in-flight reservations cap concurrency, release, and self-expire when crashed', function () {
    $store = tempStore();
    $limit = limiter($store);
    $slot1 = $limit->reserveProviderSlot(1000);
    $slot2 = $limit->reserveProviderSlot(1001);
    check($slot1 !== null && $slot2 !== null, 'both concurrency slots admit');
    check($limit->reserveProviderSlot(1002) === null, 'third concurrent call is refused');
    $limit->releaseProviderSlot($slot1, 1003);
    check($limit->reserveProviderSlot(1004) !== null, 'released slot is reusable');
    // crash simulation: slot2 never released
    check($limit->reserveProviderSlot(1060) === null, 'stale reservation still holds within the window');
    check($limit->reserveProviderSlot(2062) !== null, 'stale reservation self-expires after 60s');
});

t('origin policy: exact match required, referer fallback, non-browser clients admitted', function () {
    $server = ['HTTP_HOST' => 'chesstutorstarter.test', 'HTTPS' => 'on'];
    check(CoachAccessPolicy::originAllowed(['HTTP_HOST' => 'chesstutorstarter.test', 'HTTPS' => 'on',
        'HTTP_ORIGIN' => 'https://chesstutorstarter.test']) === true, 'exact origin match');
    check(CoachAccessPolicy::originAllowed($server + ['HTTP_ORIGIN' => 'https://evil.example']) === false,
        'foreign origin is rejected');
    check(CoachAccessPolicy::originAllowed($server + ['HTTP_REFERER' => 'https://evil.example/page']) === false,
        'foreign referer is rejected');
    check(CoachAccessPolicy::originAllowed($server + ['HTTP_REFERER' => 'https://chesstutorstarter.test/']) === true,
        'matching referer is accepted');
    check(CoachAccessPolicy::originAllowed($server) === true,
        'no origin or referer: a non-browser client passes through quotas');
});

t('session ids are opaque, hashed server-side and carried in a hardened cookie', function () {
    $id = CoachAccessPolicy::issueSessionId();
    check(strlen($id) === 64 && ctype_xdigit($id), 'opaque 32-byte hex id');
    check(CoachAccessPolicy::issueSessionId() !== $id, 'never predictable');
    $hash = CoachAccessPolicy::sessionHash($id);
    check($hash !== $id && strlen($hash) === 64, 'store keeps only the hash');
    check(CoachAccessPolicy::sessionHash($id) === $hash, 'stable for the same salt/store');
    $header = CoachAccessPolicy::cookieHeader($id, false);
    check(str_starts_with($header, 'ctcoach=' . $id), 'cookie carries the id');
    check(str_contains($header, 'HttpOnly') && str_contains($header, 'SameSite=Lax'), 'hardened attributes');
    check(str_contains(CoachAccessPolicy::cookieHeader($id, true), 'Secure'), 'Secure on HTTPS');
});
