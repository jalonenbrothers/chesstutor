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

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

// Analysts never see raw exceptions, and PHP's wall clock accommodates the
// free-model router timeouts configured below.
ini_set('display_errors', '0');
error_reporting(E_ALL);
if (function_exists('set_time_limit')) {
    @set_time_limit(120);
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
require_once dirname(__DIR__, 2) . '/src/Tutor/QuotaStore.php';
require_once dirname(__DIR__, 2) . '/src/Tutor/RateLimiter.php';

if (!CoachAccessPolicy::originAllowed($_SERVER)) {
    send(403, ['message' => 'AI coaching is unavailable for this request.', 'mode' => 'error', 'context_id' => '', 'schema_version' => 1]);
}

// Anonymous quota handle: an opaque server-issued cookie, hashed server-side.
// Max-Age rotates it daily; a pinned cookie stays bounded by the day cap.
$cookieName = CoachAccessPolicy::SESSION_COOKIE;
$sessionId = preg_match('/\A[0-9a-f]{64}\z/', (string)($_COOKIE[$cookieName] ?? '')) === 1
    ? (string)$_COOKIE[$cookieName]
    : CoachAccessPolicy::issueSessionId();
if (!isset($_COOKIE[$cookieName])) {
    header('Set-Cookie: ' . CoachAccessPolicy::cookieHeader($sessionId, !empty($_SERVER['HTTPS'])), false);
}

$quotaDir = (string)(getenv('CHESSTUTOR_QUOTA_DIR') ?: dirname(__DIR__, 2) . '/var/quota');
$limiter = new RateLimiter(new FileQuotaStore($quotaDir), [
    'session_minute' => (int)(getenv('COACH_SESSION_PER_MINUTE') ?: 6),
    'session_day' => (int)(getenv('COACH_SESSION_PER_DAY') ?: 80),
    'ip_minute' => (int)(getenv('COACH_IP_PER_MINUTE') ?: 30),
    'inflight' => (int)(getenv('COACH_GLOBAL_INFLIGHT') ?: 2)
]);
$decision = $limiter->admit(
    CoachAccessPolicy::sessionHash($sessionId),
    CoachAccessPolicy::sessionHash('ip|' . (string)($_SERVER['REMOTE_ADDR'] ?? '')) // salted cohort, no raw IP
);
if (!$decision['ok']) {
    $retryAfter = min(60, max(1, (int)$decision['retry_after']));
    header("Retry-After: {$retryAfter}");
    send(429, [
        'message' => 'The coach is taking a short breather — please try again in a moment.',
        'mode' => 'error',
        'context_id' => '',
        'schema_version' => 1,
        'retry_after_seconds' => $retryAfter
    ]);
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

$timeout = AppConfig::openrouterTimeout() ?: OpenRouterClient::DEFAULT_TIMEOUT_SECONDS;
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

// Global provider concurrency cap (M4.3.1): reserved BEFORE the call,
// released in the finally below; an abandoned reservation self-expires
// after 60s inside the store. Saturation is a typed 429, never a queue.
$inflight = $limiter->reserveProviderSlot();
if ($inflight === null) {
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
// still self-expires after 60s inside the store.
register_shutdown_function(fn() => $limiter->releaseProviderSlot($inflight));

try {
    $service = new TutorService($provider);
    send(200, $service->coach($request['context']));
} catch (TutorProviderException $error) {
    error_log('[chess-tutor] provider error ' . $error->errorCode . ': ' . $error->getMessage());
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
    send(500, [
        'message' => 'The AI tutor could not respond. Please try again later.',
        'mode' => 'error',
        'context_id' => '',
        'schema_version' => TutorPrompt::REPLY_SCHEMA_VERSION
    ]);
}
