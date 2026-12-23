<?php
declare(strict_types=1);
require_once dirname(__DIR__, 2) . '/src/AppConfig.php';

// Never let PHP diagnostics bleed into a JSON response body: a stray warning
// in front of the JSON makes the client treat even valid replies as network
// failures. Errors keep going to the error log.
ini_set('display_errors', '0');
error_reporting(E_ALL);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

/**
 * Retired legacy tutor endpoint (M4.3.2.1 P1-C). The route keeps its documented
 * development-only request contract (method gating, tight schema, body cap
 * and production 403) but NEVER makes a provider call, with or without a
 * configured key: every valid request gets the same non-billable deprecation
 * answer pointing at the governed /api/coach.php panel. The former direct
 * OpenRouter call bypassed anonymous sessions, rate limits, concurrency caps
 * and the budget ledger, so spending money through this route is no longer
 * possible by construction — there is nothing to bypass governance with.
 */
function send(int $code, string $message, string $mode = 'deprecation'): never
{
    http_response_code($code);
    echo json_encode(['message' => $message, 'mode' => $mode], JSON_THROW_ON_ERROR);
    exit;
}

const DEPRECATION_MESSAGE = 'This legacy tutor API has retired its direct AI calls. '
    . 'The board, lessons and offline hints still work — the Coach panel (Explain and Ask) '
    . 'is the supported home of AI coaching.';
const MAX_BODY_BYTES = 4096;
// Piece placement (8 ranks), turn, castling, en passant, halfmove, fullmove.
const FEN_PATTERN = '/\A(?:[pnbrqkPNBRQK1-8]+\/){7}[pnbrqkPNBRQK1-8]+\s[bw]\s(?:[KQkq]{1,4}|-)\s(?:-|[a-h][36])\s(?:0|[1-9]\d*)\s(?:0|[1-9]\d*)\z/';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    header('Allow: POST');
    send(405, 'Please use POST for tutor questions.');
}

// The development gate keeps its 403 shape outside development: no request
// work happens in production or staging, exactly as before.
if (AppConfig::environment() !== 'development') {
    send(403, 'AI tutoring is unavailable in this environment.', 'error');
}

if ((int)($_SERVER['CONTENT_LENGTH'] ?? 0) > MAX_BODY_BYTES) {
    send(413, 'Message too large.', 'error');
}
$raw = file_get_contents('php://input', false, null, 0, MAX_BODY_BYTES + 1);
if ($raw === false || strlen($raw) > MAX_BODY_BYTES) {
    send(413, 'Message too large.', 'error');
}
try {
    $request = json_decode($raw, true, 64, JSON_THROW_ON_ERROR);
} catch (JsonException) { send(400, 'Invalid JSON.', 'error'); }
if (!is_array($request) || array_is_list($request)) { send(400, 'Expected a JSON object.', 'error'); }

// The input contract stays enforced so existing tooling sees honest answers
// about what it sends — the route simply cannot spend anything anymore.
if (!is_string($request['fen'] ?? null)) { send(422, 'The position must be a FEN string.', 'error'); }
if (!is_string($request['last_move'] ?? null)) { send(422, 'The last move must be a string.', 'error'); }
if (!is_string($request['question'] ?? null)) { send(422, 'The question must be a string.', 'error'); }

$fen = $request['fen'];
$move = $request['last_move'];
$question = $request['question'];

if (strlen($fen) < 8 || strlen($fen) > 130 || preg_match(FEN_PATTERN, $fen) !== 1) {
    send(422, 'Invalid chess position.', 'error');
}
if (strlen($move) > 20 || preg_match('/\A[\x21-\x7E]{0,18}\z/', $move) !== 1) {
    send(422, 'Invalid last move.', 'error');
}
$question = trim($question);
if ($question === '') { send(422, 'Please ask a question.', 'error'); }
if (preg_match('/\A\z/u', $question) === false) { send(422, 'Invalid question encoding.', 'error'); }
if (preg_match_all('/./us', $question) > 200) { send(422, 'The question is too long.', 'error'); }
if (preg_match('/[\x00-\x1F\x7F]/', $question) === 1) { send(422, 'Invalid characters in question.', 'error'); }

// Non-billable by construction: no provider client is constructed here, so a
// configured key cannot make this route spend money (proven by the smoke
// negative test, which runs with a configured key and still gets this).
send(200, DEPRECATION_MESSAGE);
