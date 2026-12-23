<?php
declare(strict_types=1);

/**
 * M4.3.1 governance tests: anonymous session admission, atomic quota
 * buckets, in-flight reservations and origin policy — all offline, with
 * injected clocks and temp stores, per docs/M4_3_THREAT_MODEL_AND_API_POLICY.md.
 */

require_once __DIR__ . '/../src/Tutor/CoachAccessPolicy.php';
require_once __DIR__ . '/../src/Tutor/QuotaStoreException.php';
require_once __DIR__ . '/../src/Tutor/QuotaStore.php';
require_once __DIR__ . '/../src/Tutor/RateLimiter.php';

function tempStore(): FileQuotaStore
{
    $dir = sys_get_temp_dir() . '/chesstutor-quota-test-' . bin2hex(random_bytes(4));
    return new FileQuotaStore($dir);
}

function limiter(QuotaStore $store, array $overrides = [], int $slotLease = RateLimiter::DEFAULT_SLOT_LEASE_SECONDS): RateLimiter
{
    return new RateLimiter($store, $overrides + [
        'session_minute' => 3,
        'session_day' => 5,
        'ip_minute' => 4,
        'inflight' => 2
    ], null, $slotLease);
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
    $limit = limiter($store, [], 130); // deadline-sized default lease
    $slot1 = $limit->reserveProviderSlot(1000);
    $slot2 = $limit->reserveProviderSlot(1001);
    check($slot1 !== null && $slot2 !== null, 'both concurrency slots admit');
    check($limit->reserveProviderSlot(1002) === null, 'third concurrent call is refused');
    // Deadline alignment (P1-D): two live requests still running past the
    // OLD hard-coded 60s lease keep their reservations — the concurrency
    // cap must hold for requests as long as the provider deadline allows.
    check($limit->reserveProviderSlot(1059) === null,
        'a live long request keeps its reservation at t+59s');
    check($limit->reserveProviderSlot(1099) === null,
        'reservations last up to the deadline-sized lease');
    $limit->releaseProviderSlot($slot1, 1100);
    check($limit->reserveProviderSlot(1101) !== null, 'released slot is reusable');
    // crash simulation: slot2 never released; its lease expires at t=1131
    check($limit->reserveProviderSlot(1130) === null, 'an abandoned reservation still holds within the lease');
    check($limit->reserveProviderSlot(1131) !== null, 'an abandoned reservation self-expires at the lease');
});

t('the in-flight lease is injectable and honours the configured provider deadline (P1-D)', function () {
    $store = tempStore();
    $lease5 = limiter($store, [], 5);
    check($lease5->reserveProviderSlot(0) !== null, 'reserves with a 5s lease');
    check($lease5->reserveProviderSlot(1) !== null, 'second slot within the lease');
    check($lease5->reserveProviderSlot(4) === null, 'reservations hold until genuine lease expiry');
    check($lease5->reserveProviderSlot(6) !== null, 'expired reservations self-expire');
    // an explicitly oversized misconfiguration is clamped at the endpoint,
    // the limiter itself only honours what it is given.
    $leaseLong = limiter($store, [], 120 + 10);
    $leaseLong->reserveProviderSlot(2000);
    $leaseLong->reserveProviderSlot(2001);
    check($leaseLong->reserveProviderSlot(2110) === null,
        'a maximum-deadline lease holds a live request past 60s');
});

t('storage failures deny admission instead of fabricating counters (P1-C)', function () {
    // A nonexistent path under a regular FILE as its parent: mkdir() cannot
    // succeed, every open fails.
    $blocker = sys_get_temp_dir() . '/chesstutor-block-' . bin2hex(random_bytes(4));
    file_put_contents($blocker, 'not a directory');
    try {
        $denied = new RateLimiter(new FileQuotaStore($blocker . '/quota'), ['session_minute' => 5]);
        $decision = $denied->admit('s', 'i', 1000);
        check($decision['ok'] === false, 'an unusable store denies admission');
        check(($decision['reason'] ?? '') === 'storage', 'the denial is typed as storage');
        check(!empty($decision['storage']), 'storage denials are distinguishable from quota denials');
    } finally {
        @unlink($blocker);
    }
});

t('corrupt quota payloads deny instead of reinitializing an empty bucket (P1-C)', function () {
    $store = tempStore();
    // Write garbage where the session_day bucket for this key lives.
    $file = $store->bucketFilePath('session_day', 'key-x');
    mkdir(dirname($file), 0777, true);
    file_put_contents($file, '{"count": 3, "window_start": "corrupted');
    check(file_get_contents($file) !== false, 'corruption planted');
    $limit = limiter($store);
    $decision = $limit->admit('key-x', 'irrelevant', 1000);
    check($decision['ok'] === false, 'corrupt store data cannot admit');
    check(($decision['reason'] ?? '') === 'storage', 'corruption is a typed storage failure');
});

t('a slot is never granted when the store cannot persist it (P1-C)', function () {
    $blocker = sys_get_temp_dir() . '/chesstutor-block-' . bin2hex(random_bytes(4));
    file_put_contents($blocker, 'not a directory');
    try {
        $denied = new RateLimiter(new FileQuotaStore($blocker . '/quota'), ['inflight' => 2]);
        $caught = false;
        try {
            $denied->reserveProviderSlot();
        } catch (QuotaStoreException) {
            $caught = true;
        }
        check($caught, 'slot reservation against a broken store raises the typed failure');
    } finally {
        @unlink($blocker);
    }
    $working = limiter(tempStore(), ['inflight' => 1]);
    $slot = $working->reserveProviderSlot(0);
    check($slot !== null, 'a persisted slot is granted');
    check($working->reserveProviderSlot(1) === null, 'the persisted slot is genuinely held');
    $working->releaseProviderSlot($slot, 2); // best-effort release never throws
    check(true, 'release is silently best-effort');
});

t('a fresh bucket file seeds cleanly; only corrupt non-empty payloads fail (P1-C)', function () {
    $store = tempStore();
    $first = $store->increment('session_minute', 'fresh', 60, 10);
    check($first === ['count' => 1, 'window_start' => 10], 'first increment seeds the bucket');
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

t('origin policy behind Traefik: backend HTTP answers HTTPS origins when the public origin is configured (P0-A)', function () {
    // Apache behind the TLS-terminating proxy: PHP observes plain HTTP and
    // cannot learn the browser scheme from $_SERVER['HTTPS'].
    $backend = ['HTTP_HOST' => 'chesstutorstarter.test', 'REMOTE_ADDR' => '172.20.0.9'];
    putenv('CHESSTUTOR_PUBLIC_ORIGIN=https://chesstutorstarter.test');
    try {
        check(CoachAccessPolicy::originAllowed($backend
            + ['HTTP_ORIGIN' => 'https://chesstutorstarter.test']) === true,
            'HTTPS browser origin accepted behind the TLS front door');
        check(CoachAccessPolicy::originAllowed($backend
            + ['HTTP_REFERER' => 'https://chesstutorstarter.test/practice']) === true,
            'HTTPS referer accepted');
        check(CoachAccessPolicy::originAllowed($backend
            + ['HTTP_ORIGIN' => 'http://chesstutorstarter.test']) === false,
            'scheme downgrade rejected');
        check(CoachAccessPolicy::originAllowed($backend
            + ['HTTP_ORIGIN' => 'https://chesstutorstarter.test:8443']) === false,
            'foreign port rejected');
        check(CoachAccessPolicy::originAllowed($backend
            + ['HTTP_ORIGIN' => 'https://evil.example']) === false,
            'foreign origin still rejected');
        check(CoachAccessPolicy::originAllowed($backend) === true,
            'non-browser clients stay admitted through quotas');
        check(CoachAccessPolicy::cookieSecure($backend) === true,
            'session cookie is Secure under the HTTPS front door');
    } finally {
        putenv('CHESSTUTOR_PUBLIC_ORIGIN');
    }
});

t('origin policy: loopback development access stays usable next to a configured public origin', function () {
    putenv('CHESSTUTOR_PUBLIC_ORIGIN=https://chesstutorstarter.test');
    try {
        $local = ['HTTP_HOST' => '127.0.0.1:8083', 'REMOTE_ADDR' => '127.0.0.1'];
        check(CoachAccessPolicy::originAllowed($local
            + ['HTTP_ORIGIN' => 'http://127.0.0.1:8083']) === true,
            'direct loopback origin accepted in development');
        check(CoachAccessPolicy::originAllowed($local
            + ['HTTP_ORIGIN' => 'http://127.0.0.1:8084']) === false,
            'a foreign loopback port is still an origin mismatch');
        // Behind a configured public front door the backend server sees HTTP
        // for browser HTTPS traffic; the Secure cookie decision must follow
        // the configured origin, not the observed transport.
        check(CoachAccessPolicy::cookieSecure($local) === true,
            'cookie Secure follows the configured front door, not the backend transport');
    } finally {
        putenv('CHESSTUTOR_PUBLIC_ORIGIN');
    }
});

t('origin policy: a malformed configured public origin fails closed, never open', function () {
    putenv('CHESSTUTOR_PUBLIC_ORIGIN="not a url at all');
    try {
        check(CoachAccessPolicy::originAllowed(['HTTP_HOST' => 'chesstutorstarter.test',
            'HTTPS' => 'on', 'HTTP_ORIGIN' => 'https://chesstutorstarter.test']) === false,
            'nothing is trusted when the configuration is invalid');
        check(CoachAccessPolicy::originAllowed(['HTTP_HOST' => 'chesstutorstarter.test']) === false,
            'a malformed origin also denies headerless clients (P2-F)');
    } finally {
        putenv('CHESSTUTOR_PUBLIC_ORIGIN');
    }
});

t('origin policy: headerless clients pass only under a usable configuration (P2-F)', function () {
    putenv('CHESSTUTOR_PUBLIC_ORIGIN=https://chesstutorstarter.test');
    try {
        check(CoachAccessPolicy::originAllowed(['REMOTE_ADDR' => '203.0.113.9']) === true,
            'a valid configured origin keeps admitting authorized headerless API clients');
    } finally {
        putenv('CHESSTUTOR_PUBLIC_ORIGIN');
    }
    check(CoachAccessPolicy::originAllowed(['HTTP_HOST' => 'localhost:8099', 'REMOTE_ADDR' => '127.0.0.1']) === true,
        'a local dev server with a Host header still admits headerless clients');
    check(CoachAccessPolicy::originAllowed(['REMOTE_ADDR' => '203.0.113.9']) === false,
        'no usable origin policy at all fails closed for headerless clients');
});

t('client address: REMOTE_ADDR is canonical without proxy trust (P2-G)', function () {
    $server = ['REMOTE_ADDR' => '203.0.113.7', 'HTTP_X_FORWARDED_FOR' => '198.51.100.99'];
    check(CoachAccessPolicy::clientAddress($server, []) === '203.0.113.7',
        'a spoofable forwarded header is ignored without trust');
    $proxy = ['REMOTE_ADDR' => '203.0.113.7'];
    check(CoachAccessPolicy::clientAddress($proxy, ['10.0.0.0/8']) === '203.0.113.7',
        'a direct client address is used as-is');
});

t('client address: trusted proxies unlock the rightmost untrusted forwarded hop', function () {
    $trust = ['172.16.0.0/12', '10.0.0.5'];
    $single = ['REMOTE_ADDR' => '172.16.0.9', 'HTTP_X_FORWARDED_FOR' => '203.0.113.7'];
    check(CoachAccessPolicy::clientAddress($single, $trust) === '203.0.113.7',
        'one trusted proxy hop reveals the client');
    $chained = ['REMOTE_ADDR' => '10.0.0.5', 'HTTP_X_FORWARDED_FOR' => '203.0.113.7, 172.16.0.9'];
    check(CoachAccessPolicy::clientAddress($chained, $trust) === '203.0.113.7',
        'trusted chained proxies are walked past');
    $garbage = ['REMOTE_ADDR' => '172.16.0.9', 'HTTP_X_FORWARDED_FOR' => 'definitely not an ip'];
    check(CoachAccessPolicy::clientAddress($garbage, $trust) === '172.16.0.9',
        'malformed forwarded data degrades to the proxy-wide cohort');
    $proxiesOnly = ['REMOTE_ADDR' => '172.16.0.9', 'HTTP_X_FORWARDED_FOR' => '172.16.0.9, 10.0.0.5'];
    check(CoachAccessPolicy::clientAddress($proxiesOnly, $trust) === '172.16.0.9',
        'only trusted hops in the chain: safe proxy-wide cohort');
});

t('session tokens are server-signed, expiring and reissued on any fault (P1-B)', function () {
    $secret = str_repeat('a', 64);
    $token = CoachAccessPolicy::issueSessionToken($secret, 1000);
    check($token !== null, 'a secret issues a token');
    [$id, $expires, $signature] = explode('.', (string)$token);
    check(strlen($id) === 64 && ctype_xdigit($id), 'opaque 32-byte hex id');
    check((int)$expires === 1000 + 86400, 'server-enforced 24h expiry');
    check(strlen($signature) === 64, 'HMAC signature carries');
    check(CoachAccessPolicy::verifySessionToken($secret, $token, 1000) === $id, 'valid token verifies');
    // Forged but well-shaped cookies — the old syntactic-only hole.
    $forgedId = bin2hex(random_bytes(32));
    $forged = $forgedId . '.' . (string)(1000 + 3600) . '.' . hash('sha256', 'not the signature');
    check(CoachAccessPolicy::verifySessionToken($secret, $forged, 1000) === null,
        'well-shaped but forged cookie is rejected');
    $tampered = $id . '.' . (string)($expires + 3600) . '.' . $signature;
    check(CoachAccessPolicy::verifySessionToken($secret, $tampered, 1000) === null,
        'signature does not cover a stretched expiry');
    $expired = CoachAccessPolicy::issueSessionToken($secret, 1000);
    check(CoachAccessPolicy::verifySessionToken($secret, (string)$expired, 1000 + 86401) === null,
        'expired tokens rotate instead of renewing');
    check(CoachAccessPolicy::verifySessionToken('different-secret', $token, 1000) === null,
        'signature verification is secret-bound');
    foreach (['', 'ahasnonedots', '.123.', 'zz.' . (string)(2000) . '.' . str_repeat('b', 64),
        $id . '.abc.' . $signature] as $junk) {
        check(CoachAccessPolicy::verifySessionToken($secret, $junk, 1000) === null,
            "malformed shapes are rejected: {$junk}");
    }
    check(CoachAccessPolicy::issueSessionToken('', 1000) === null
        && CoachAccessPolicy::verifySessionToken('', (string)$token, 1000) === null,
        'without a server secret no session can be issued or verified');
});

t('the session secret comes from the dedicated env, else a generated key file in a writable store', function () {
    $dir = sys_get_temp_dir() . '/chesstutor-secret-test-' . bin2hex(random_bytes(4));
    try {
        $first = CoachAccessPolicy::sessionSecret($dir);
        check(preg_match('/\A[0-9a-f]{64}\z/', $first) === 1, 'random 32-byte secret generated');
        check(CoachAccessPolicy::sessionSecret($dir) === $first, 'stable across requests');
        putenv('CHESSTUTOR_SESSION_SECRET=' . str_repeat('c', 64));
        check(CoachAccessPolicy::sessionSecret($dir) === str_repeat('c', 64),
            'explicit env secret wins over the generated file');
        putenv('CHESSTUTOR_SESSION_SECRET');
    } finally {
        @unlink($dir . '/session-secret');
        @rmdir($dir);
    }
});

t('session secret initialization is concurrency-safe: parallel cold starts agree (P2-E)', function () {
    $dir = sys_get_temp_dir() . '/chesstutor-secret-race-' . bin2hex(random_bytes(4));
    $workers = 8;
    $script = 'usleep(random_int(0, 40000));'
        . ' require ' . var_export(__DIR__ . '/../src/Tutor/CoachAccessPolicy.php', true) . ';'
        . ' echo CoachAccessPolicy::sessionSecret(' . var_export($dir, true) . ');';
    try {
        $procs = [];
        $outputs = [];
        for ($i = 0; $i < $workers; $i++) {
            $pipes = [];
            $procs[] = proc_open([PHP_BINARY, '-r', $script], [1 => ['pipe', 'w']], $pipes);
            $outputs[] = $pipes[1];
        }
        $secrets = [];
        foreach ($procs as $index => $proc) {
            $secrets[] = trim((string)stream_get_contents($outputs[$index]));
            fclose($outputs[$index]);
            proc_close($proc);
        }
        check(count(array_unique($secrets)) === 1,
            'every parallel first-request worker signs with the same secret');
        check(preg_match('/\A[0-9a-f]{64}\z/', (string)$secrets[0]) === 1,
            'the shared secret is a quality 32-byte hex key');
        check(CoachAccessPolicy::sessionSecret($dir) === $secrets[0],
            'the store keeps the winner after the race, exactly as re-read later');
    } finally {
        @unlink($dir . '/session-secret');
        @rmdir($dir);
    }
});

t('quota identities remain salted hashes of the raw handle', function () {
    $hash = CoachAccessPolicy::sessionHash('secret-material', 'session-id');
    check($hash !== 'session-id' && strlen($hash) === 64, 'store keeps only the hash');
    check(CoachAccessPolicy::sessionHash('secret-material', 'session-id') === $hash, 'stable for one salt');
    check(CoachAccessPolicy::sessionHash('other-material', 'session-id') !== $hash, 'no cross-installation reuse');
});

t('the session cookie carries the signed token with hardened attributes', function () {
    $token = CoachAccessPolicy::issueSessionToken(str_repeat('d', 64), 5000);
    $header = CoachAccessPolicy::cookieHeader($token, false);
    check(str_starts_with($header, 'ctcoach=' . $token), 'cookie carries the signed token');
    check(str_contains($header, 'Max-Age=86400') && str_contains($header, 'HttpOnly')
        && str_contains($header, 'SameSite=Lax'), 'hardened attributes');
    check(str_contains(CoachAccessPolicy::cookieHeader($token, true), 'Secure'), 'Secure on HTTPS');
    check(!str_contains($header, 'Secure'), 'plain transport stays usable in local development');
});
