<?php
declare(strict_types=1);
require_once dirname(__DIR__, 2) . '/src/AppConfig.php';
require_once dirname(__DIR__, 2) . '/src/Tutor/TutorProviderException.php';
require_once dirname(__DIR__, 2) . '/src/OpenRouterClient.php';

// Never let PHP diagnostics bleed into a JSON response body: a stray warning
// in front of the JSON makes the client treat even valid replies as network
// failures. Errors keep going to the error log.
ini_set('display_errors', '0');
error_reporting(E_ALL);

// Free-model routers such as 'openrouter/free' can legitimately take tens of
// seconds; PHP's default per-request wall-clock limit would otherwise kill
// the request before the generous cURL timeout below can do its job.
if (function_exists('set_time_limit')) {
    @set_time_limit(120);
}

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

/**
 * Prototype AI endpoint. This is a development-gated convenience, not a
 * public API: there is no authentication, rate limiting or spending cap yet.
 * Semantic FEN validation happens client-side with chess.js; here we only
 * enforce a tight structural schema (six fields, sane character classes).
 */
function send(int $code, string $message, string $mode = 'error'): never
{
    http_response_code($code);
    echo json_encode(['message' => $message, 'mode' => $mode], JSON_THROW_ON_ERROR);
    exit;
}

const MAX_BODY_BYTES = 4096;
// Piece placement (8 ranks), turn, castling, en passant, halfmove, fullmove.
const FEN_PATTERN = '/\A(?:[pnbrqkPNBRQK1-8]+\/){7}[pnbrqkPNBRQK1-8]+\s[bw]\s(?:[KQkq]{1,4}|-)\s(?:-|[a-h][36])\s(?:0|[1-9]\d*)\s(?:0|[1-9]\d*)\z/';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    header('Allow: POST');
    send(405, 'Please use POST for tutor questions.');
}

// Live AI calls are only allowed inside an explicitly trusted development setup.
// APP_ENV=development is a convenience gate, not authentication: do not expose
// this environment to the public internet. Add auth, rate limits and spending
// caps before any hosted deployment (see PROJECT_PLAN.md M4).
if (AppConfig::environment() !== 'development') {
    send(403, 'AI tutoring is unavailable in this environment.');
}

if ((int)($_SERVER['CONTENT_LENGTH'] ?? 0) > MAX_BODY_BYTES) {
    send(413, 'Message too large.');
}
$raw = file_get_contents('php://input', false, null, 0, MAX_BODY_BYTES + 1);
if ($raw === false || strlen($raw) > MAX_BODY_BYTES) {
    send(413, 'Message too large.');
}
try {
    $request = json_decode($raw, true, 64, JSON_THROW_ON_ERROR);
} catch (JsonException) { send(400, 'Invalid JSON.'); }
if (!is_array($request) || array_is_list($request)) { send(400, 'Expected a JSON object.'); }

// Every field must be present and genuinely a string; reject arrays/objects/null.
if (!is_string($request['fen'] ?? null)) { send(422, 'The position must be a FEN string.'); }
if (!is_string($request['last_move'] ?? null)) { send(422, 'The last move must be a string.'); }
if (!is_string($request['question'] ?? null)) { send(422, 'The question must be a string.'); }

$fen = $request['fen'];
$move = $request['last_move'];
$question = $request['question'];

if (strlen($fen) < 8 || strlen($fen) > 130 || preg_match(FEN_PATTERN, $fen) !== 1) {
    send(422, 'Invalid chess position.');
}
if (strlen($move) > 20 || preg_match('/\A[\x21-\x7E]{0,18}\z/', $move) !== 1) {
    // Advisory context only; never treated as verified chess evidence.
    send(422, 'Invalid last move.');
}
$question = trim($question);
if ($question === '') { send(422, 'Please ask a question.'); }
if (preg_match('/\A\z/u', $question) === false) { send(422, 'Invalid question encoding.'); }
if (preg_match_all('/./us', $question) > 200) { send(422, 'The question is too long.'); }
if (preg_match('/[\x00-\x1F\x7F]/', $question) === 1) { send(422, 'Invalid characters in question.'); }

// Local-dev configuration only; do not place credentials inside public/.
// Priority: environment variables, then config/config.php (the real,
// gitignored environment file), then the legacy config/.env file.
$config = AppConfig::openrouter();
$key = $config['api_key'];
$model = $config['model'];
if (!$key || !$model) {
    send(200, 'The board, lessons and analysis work offline. To enable AI explanations, copy config/config.php.example to config/config.php (or config/.env.example to config/.env) and set OPENROUTER_API_KEY and OPENROUTER_MODEL. AI replies are general chess coaching only — verified move analysis comes from the Analyse button, never from this text.', 'setup');
}
try {
    // Free-model routers like 'openrouter/free' can take 10-60+ seconds; the
    // default keeps generous headroom (see OpenRouterClient).
    $timeout = AppConfig::openrouterTimeout() ?: OpenRouterClient::DEFAULT_TIMEOUT_SECONDS;
    $client = new OpenRouterClient($key, $model, $timeout);
    send(200, $client->explain($fen, $move, $question), 'ai');
} catch (TutorProviderException $error) {
    // Expected, typed provider failures carry a pre-approved client message.
    error_log('[chess-tutor] provider error ' . $error->errorCode . ': ' . $error->getMessage());
    send($error->httpStatus >= 400 && $error->httpStatus < 600 ? $error->httpStatus : 502,
        $error->clientMessage(), 'error');
} catch (Throwable $error) {
    // Unexpected internal failures must never leak their text to the browser.
    error_log('[chess-tutor] AI API failed: ' . get_class($error) . ': ' . $error->getMessage());
    send(500, 'The AI tutor could not respond. Please try again later.', 'error');
}
