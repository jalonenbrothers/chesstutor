<?php
declare(strict_types=1);

/**
 * POST /api/coach.php — M4.1 AI coach endpoint (development-gated).
 *
 * Accepts the versioned teaching context built by public/js/tutor/
 * TeachingContext.js, has it validated and answered by TutorService, and
 * returns the same response envelope as /api/tutor.php extended with the
 * context id so the client can drop answers for moved-on boards. The legacy
 * tutor.php stays untouched until this endpoint is trusted in review.
 */
require_once dirname(__DIR__, 2) . '/src/AppConfig.php';
require_once dirname(__DIR__, 2) . '/src/Tutor/TutorProviderException.php';
require_once dirname(__DIR__, 2) . '/src/OpenRouterClient.php';
require_once dirname(__DIR__, 2) . '/src/Tutor/TutorService.php';
require_once dirname(__DIR__, 2) . '/src/Tutor/OpenRouterProvider.php';
require_once dirname(__DIR__, 2) . '/src/Tutor/TutorProviderResult.php';
require_once dirname(__DIR__, 2) . '/src/Tutor/BudgetConfig.php';
require_once dirname(__DIR__, 2) . '/src/Tutor/BudgetLedger.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

// Analysts never see raw exceptions, and PHP's wall clock accommodates the
// free-model router timeouts configured below.
ini_set('display_errors', '0');
error_reporting(E_ALL);
// Aligned deadlines (M4.3.1.1 P1-D): one clamped effective provider timeout
// drives the transport, the wall clock AND the in-flight lease, so a live
// request can never outlive its own reservation.
$providerTimeout = max(
    OpenRouterClient::MIN_TIMEOUT_SECONDS,
    min(OpenRouterClient::MAX_TIMEOUT_SECONDS, AppConfig::openrouterTimeout() ?: OpenRouterClient::DEFAULT_TIMEOUT_SECONDS)
);
if (function_exists('set_time_limit')) {
    @set_time_limit($providerTimeout + 30);
}

function send(int $code, array $payload): never
{
    http_response_code($code);
    echo json_encode($payload, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
    exit;
}

// Live AI coaching is a development-only convenience, never a public API.
if (AppConfig::environment() !== 'development') {
    send(403, ['message' => 'AI coaching is unavailable in this environment.', 'mode' => 'error', 'context_id' => '', 'schema_version' => 1]);
}

// Method gating comes first: non-POST traffic never issues sessions or
// spends quota buckets.
if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    header('Allow: POST');
    send(405, ['message' => 'Please use POST for coach questions.', 'mode' => 'error', 'context_id' => '', 'schema_version' => 1]);
}

// ---------------------------------------------------------------------------
// M4.3.1 governance: origin policy, anonymous session admission and atomic
// rate limits — all BEFORE any request work, per
// docs/M4_3_THREAT_MODEL_AND_API_POLICY.md. Fail closed everywhere.
// ---------------------------------------------------------------------------
require_once dirname(__DIR__, 2) . '/src/Tutor/CoachAccessPolicy.php';
require_once dirname(__DIR__, 2) . '/src/Tutor/QuotaStoreException.php';
require_once dirname(__DIR__, 2) . '/src/Tutor/QuotaStore.php';
require_once dirname(__DIR__, 2) . '/src/Tutor/RateLimiter.php';

if (!CoachAccessPolicy::originAllowed($_SERVER)) {
    send(403, ['message' => 'AI coaching is unavailable for this request.', 'mode' => 'error', 'context_id' => '', 'schema_version' => 1]);
}

// Anonymous quota handle: an opaque id inside an HMAC-signed, expiring token
// issued by the server (M4.3.1.1 P1-B). Any missing, malformed, forged or
// expired cookie is reissued — a scripted client can never mint fresh quota
// identities by picking its own cookie values. Max-Age also rotates daily,
// and expiry is enforced server-side, not by the browser alone.
$quotaDir = (string)(getenv('CHESSTUTOR_QUOTA_DIR') ?: dirname(__DIR__, 2) . '/var/quota');
$store = new FileQuotaStore($quotaDir);
$now = time();
$secret = CoachAccessPolicy::sessionSecret($quotaDir);
$cookieName = CoachAccessPolicy::SESSION_COOKIE;
$sessionId = CoachAccessPolicy::verifySessionToken($secret, (string)($_COOKIE[$cookieName] ?? ''), $now);
if ($sessionId === null) {
    $token = CoachAccessPolicy::issueSessionToken($secret, $now);
    if ($token !== null) {
        $sessionId = explode('.', $token)[0];
        header('Set-Cookie: ' . CoachAccessPolicy::cookieHeader($token, CoachAccessPolicy::cookieSecure($_SERVER)), false);
    } else {
        // No server-side secret available: no authentic session can be
        // issued, so the per-session bucket degrades to the per-IP cohort
        // instead of trusting client input.
        $sessionId = 'ip';
    }
}

// Cohort identity (M4.3.1.1 P2-G): forwarded headers are honoured only from
// explicitly trusted proxy networks; otherwise REMOTE_ADDR is canonical,
// which intentionally groups every user behind the reverse proxy into one
// proxy-wide bucket (the safe direction — shared 429s, never bypasses).
$trustedProxies = array_filter(explode(',', (string)(getenv('CHESSTUTOR_TRUSTED_PROXIES') ?: '')));
$clientAddress = CoachAccessPolicy::clientAddress($_SERVER, $trustedProxies);
$hashSalt = $secret !== '' ? $secret : 'unsigned-server';
$sessionKey = $sessionId === 'ip'
    ? CoachAccessPolicy::sessionHash($hashSalt, 'ip|' . $clientAddress)
    : CoachAccessPolicy::sessionHash($hashSalt, $sessionId);
$ipKey = CoachAccessPolicy::sessionHash($hashSalt, 'ip|' . $clientAddress);

// Lease margin over the effective provider deadline: the in-flight
// reservation outlives even a maximum-length live provider call, then dies
// for crash recovery.
const COACH_SLOT_LEASE_MARGIN_SECONDS = 10;

$limiter = new RateLimiter($store, [
    'session_minute' => (int)(getenv('COACH_SESSION_PER_MINUTE') ?: 6),
    'session_day' => (int)(getenv('COACH_SESSION_PER_DAY') ?: 80),
    'ip_minute' => (int)(getenv('COACH_IP_PER_MINUTE') ?: 30),
    'inflight' => (int)(getenv('COACH_GLOBAL_INFLIGHT') ?: 2)
], null, $providerTimeout + COACH_SLOT_LEASE_MARGIN_SECONDS);
$decision = $limiter->admit($sessionKey, $ipKey, $now);
if (!$decision['ok']) {
    if (!empty($decision['storage'])) {
        // M4.3.1.1 P1-C: an unusable store denies admission outright — never
        // fabricated counters, never a provider call.
        send(503, [
            'message' => 'Coach Pip is resting for a moment. Offline hints, lessons and board analysis still work.',
            'mode' => 'error',
            'context_id' => '',
            'schema_version' => 1
        ]);
    }
    // Accurate, window-bounded retry hints (M4.3.1.1 P2-H): a day quota may
    // legitimately suggest hours, a minute quota never more than 60s.
    $retryAfter = max(1, min(86400, (int)($decision['retry_after'] ?? 1)));
    $message = ($decision['reason'] ?? '') === 'session_day'
        ? "You have used today\u{2019}s coach questions. Offline hints, lessons and analysis still work \u{2014} new questions unlock tomorrow!"
        : 'The coach is taking a short breather — please try again in a moment.';
    header("Retry-After: {$retryAfter}");
    send(429, [
        'message' => $message,
        'mode' => 'error',
        'context_id' => '',
        'schema_version' => 1,
        'retry_after_seconds' => $retryAfter
    ]);
}
// Retention (M4.3.1.1 P2-H): bucket files idle past the retention bound are
// dropped opportunistically; cleanup failures never affect admission.
if (random_int(1, 200) === 1) {
    try {
        $store->prune($now);
    } catch (Throwable) { // best effort only
    }
}

const MAX_BODY_BYTES = 8192;
if ((int)($_SERVER['CONTENT_LENGTH'] ?? 0) > MAX_BODY_BYTES) {
    send(413, ['message' => 'Message too large.', 'mode' => 'error', 'context_id' => '', 'schema_version' => 1]);
}
$raw = file_get_contents('php://input', false, null, 0, MAX_BODY_BYTES + 1);
if ($raw === false || strlen($raw) > MAX_BODY_BYTES) {
    send(413, ['message' => 'Message too large.', 'mode' => 'error', 'context_id' => '', 'schema_version' => 1]);
}
try {
    $request = json_decode($raw, true, 16, JSON_THROW_ON_ERROR);
} catch (JsonException) {
    send(400, ['message' => 'Invalid JSON.', 'mode' => 'error', 'context_id' => '', 'schema_version' => 1]);
}
if (!is_array($request) || array_is_list($request) || !isset($request['context']) || !is_array($request['context'])) {
    send(422, ['message' => 'Expected {"context": {...}}.', 'mode' => 'error', 'context_id' => '', 'schema_version' => 1]);
}

$config = AppConfig::openrouter();
// OPENROUTER_DISABLED and empty configuration both surface as empty key or
// model here (openrouter() already applies the kill switch), so the setup
// branch is reached without reaching beyond AppConfig's public contract.
if ($config['api_key'] === '' || $config['model'] === '') {
    require_once dirname(__DIR__, 2) . '/src/Tutor/TutorContextValidator.php';
    require_once dirname(__DIR__, 2) . '/src/Tutor/TutorPrompt.php';
    try {
        $context = TutorContextValidator::validate($request['context']);
    } catch (TutorProviderException $error) {
        // Rejected contexts must fail as parseable JSON on every path, and
        // the validator's internal detail stays in the server log.
        error_log('[chess-tutor] coach context rejected (' . $error->errorCode . '): ' . $error->getMessage());
        send(
            $error->httpStatus >= 400 && $error->httpStatus < 600 ? $error->httpStatus : 400,
            [
                'message' => $error->clientMessage(),
                'mode' => 'error',
                'context_id' => '',
                'schema_version' => TutorPrompt::REPLY_SCHEMA_VERSION
            ]
        );
    }
    send(200, [
        'message' => TutorPrompt::fallbackMessage($context),
        'mode' => 'setup',
        'context_id' => $context['context_id'],
        'schema_version' => TutorPrompt::REPLY_SCHEMA_VERSION
    ]);
}

// Aligned deadline reuse: the provider construction consumes the same
// clamped effective timeout that sized the lease and the wall clock above.
$timeout = $providerTimeout;
// Test-only transport seam: this endpoint is already production-gated to 403
// above, so in the development environment an operator may point
// CHESSTUTOR_TEST_TRANSPORT at a PHP file returning a callable transport
// (url, body, headers, timeout) -> TutorHttpResult. CI uses it to exercise
// configured-credential routing with ZERO outbound network calls; no
// provider URL or arbitrary endpoint is honoured, and production ignores
// the variable entirely.
$transport = null;
$testTransport = getenv('CHESSTUTOR_TEST_TRANSPORT');
if (is_string($testTransport) && $testTransport !== '' && is_file($testTransport)) {
    $loaded = require $testTransport;
    $transport = is_callable($loaded) ? $loaded : null;
}
$provider = new OpenRouterProvider($config['api_key'], $config['model'], $timeout, $transport);

// ---------------------------------------------------------------------------
// M4.3.2 spending governance: a model call happens only when the atomic
// worst-case budget has been reserved. Reservation order: global daily
// tokens, then global daily request count, then the concurrency slot — each
// denial releases everything reserved before it, so no booking leaks. All
// limits are trusted server configuration; the browser is never consulted.
// ---------------------------------------------------------------------------
// The request-input bound that sizes the worst-case reservation: a policy
// input from the endpoint's enforced body cap, never client input.
$budget = BudgetConfig::fromEnv(MAX_BODY_BYTES);
if ($budget === null) {
    // Invalid configuration fails closed: no call is made, the user is not
    // told configuration details, offline play stays unaffected.
    error_log('[chess-tutor] budget configuration is invalid; provider calls denied');
    send(500, [
        'message' => 'The AI coach could not respond. Please try again later.',
        'mode' => 'error',
        'context_id' => '',
        'schema_version' => 1
    ]);
}
$ledger = new FileBudgetLedger($quotaDir);
$budgetLease = $providerTimeout + COACH_SLOT_LEASE_MARGIN_SECONDS;

$tokenReservation = $ledger->reserve(
    'global',
    'tokens',
    $budget->worstCaseTokensPerRequest,
    $budget->globalDailyTokens,
    $now,
    $budgetLease
);
if ($tokenReservation['reason'] === 'storage') {
    send(503, [
        'message' => 'Coach Pip is resting for a moment. Offline hints, lessons and board analysis still work.',
        'mode' => 'error',
        'context_id' => '',
        'schema_version' => 1
    ]);
}
if ($tokenReservation['id'] === null) {
    $retryAfter = max(1, min(86400, (int)($tokenReservation['retry_after'] ?? 86400)));
    header("Retry-After: {$retryAfter}");
    send(429, [
        'message' => "The coach has used up today\u{2019}s AI thinking time. Offline hints, lessons and analysis still work \u{2014} more AI answers unlock tomorrow!",
        'mode' => 'error',
        'context_id' => '',
        'schema_version' => 1,
        'retry_after_seconds' => $retryAfter
    ]);
}
$requestReservation = $ledger->reserve('global', 'requests', 1, $budget->globalDailyRequests, $now, $budgetLease);
if ($requestReservation['reason'] === 'storage') {
    $ledger->release('global', 'tokens', $tokenReservation['id'], $now);
    send(503, [
        'message' => 'Coach Pip is resting for a moment. Offline hints, lessons and board analysis still work.',
        'mode' => 'error',
        'context_id' => '',
        'schema_version' => 1
    ]);
}
if ($requestReservation['id'] === null) {
    $ledger->release('global', 'tokens', $tokenReservation['id'], $now);
    $retryAfter = max(1, min(86400, (int)($requestReservation['retry_after'] ?? 86400)));
    header("Retry-After: {$retryAfter}");
    send(429, [
        'message' => "The coach has answered as many questions as it may today. Offline hints, lessons and analysis still work \u{2014} see you tomorrow!",
        'mode' => 'error',
        'context_id' => '',
        'schema_version' => 1,
        'retry_after_seconds' => $retryAfter
    ]);
}

// Global provider concurrency cap (M4.3.1): reserved BEFORE the call,
// released via shutdown below; an abandoned reservation self-expires with
// the lease sized from the effective provider deadline (M4.3.1.1 P1-D), so
// a live long request never loses its own reservation. Saturation is a
// typed 429, never a queue; a store that cannot persist the slot denies.
try {
    $inflight = $limiter->reserveProviderSlot();
} catch (QuotaStoreException $error) {
    $ledger->release('global', 'requests', $requestReservation['id'], $now);
    $ledger->release('global', 'tokens', $tokenReservation['id'], $now);
    error_log('[chess-tutor] slot reservation failed: ' . $error->getMessage());
    send(503, [
        'message' => 'Coach Pip is resting for a moment. Offline hints, lessons and board analysis still work.',
        'mode' => 'error',
        'context_id' => '',
        'schema_version' => 1
    ]);
}
if ($inflight === null) {
    // Downstream denial releases every earlier booking unused.
    $ledger->release('global', 'requests', $requestReservation['id'], $now);
    $ledger->release('global', 'tokens', $tokenReservation['id'], $now);
    send(429, [
        'message' => 'The coach is with another student right now — please try again in a moment.',
        'mode' => 'error',
        'context_id' => '',
        'schema_version' => 1,
        'retry_after_seconds' => 5
    ]);
}

// Every exit path (send() exits the process; exit skips finally blocks)
// releases the reservation via shutdown; an abandoned worker's reservation
// still self-expires with the deadline-sized lease inside the store.
register_shutdown_function(function () use ($limiter, $inflight) {
    $limiter->releaseProviderSlot($inflight);
});

try {
    $service = new TutorService($provider);
    $result = $service->coachWithUsage($request['context']);
    // Settlement (M4.3.2): charge the validated provider usage when known
    // and plausible, the conservative reserved worst case otherwise (null
    // usage — timeouts, unreachable providers, fallbacks — never refunds a
    // possibly billable attempt). Request count always settles exactly 1.
    $ledger->settle('global', 'tokens', $tokenReservation['id'],
        $result['usage_tokens'], $budget->worstCaseTokensPerRequest, time());
    $ledger->settle('global', 'requests', $requestReservation['id'], 1, 1, time());
    send(200, $result['reply']);
} catch (TutorProviderException $error) {
    error_log('[chess-tutor] provider error ' . $error->errorCode . ': ' . $error->getMessage());
    if (str_starts_with($error->errorCode, 'context_')) {
        // Rejected before the provider was contacted: uncharged release.
        $ledger->release('global', 'requests', $requestReservation['id'], time());
        $ledger->release('global', 'tokens', $tokenReservation['id'], time());
    } else {
        // The attempt may still have been billable upstream: conservative
        // worst-case settlement, never a silent refund.
        $ledger->settle('global', 'tokens', $tokenReservation['id'],
            null, $budget->worstCaseTokensPerRequest, time());
        $ledger->settle('global', 'requests', $requestReservation['id'], 1, 1, time());
    }
    send(
        $error->httpStatus >= 400 && $error->httpStatus < 600 ? $error->httpStatus : 502,
        [
            'message' => $error->clientMessage(),
            'mode' => 'error',
            'context_id' => '',
            'schema_version' => TutorPrompt::REPLY_SCHEMA_VERSION
        ]
    );
} catch (Throwable $error) {
    error_log('[chess-tutor] coach failed: ' . get_class($error) . ': ' . $error->getMessage());
    // Unknown failure after the attempt began: conservative settlement.
    $ledger->settle('global', 'tokens', $tokenReservation['id'],
        null, $budget->worstCaseTokensPerRequest, time());
    $ledger->settle('global', 'requests', $requestReservation['id'], 1, 1, time());
    send(500, [
        'message' => 'The AI tutor could not respond. Please try again later.',
        'mode' => 'error',
        'context_id' => '',
        'schema_version' => TutorPrompt::REPLY_SCHEMA_VERSION
    ]);
}
