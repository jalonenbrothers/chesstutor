<?php
declare(strict_types=1);

/**
 * Server-side validation of the client-reported teaching context. The
 * browser's record is treated as untrusted input: everything is size-checked,
 * enum-checked, and revalidated structurally. These are local, client-
 * generated claims — they are never labeled server-verified anywhere.
 */
final class TutorContextValidator
{
    private const MODES = ['practice', 'guided', 'demo', 'lesson'];
    private const LEVELS = ['beginner'];
    private const INTENTS = ['explain', 'hint', 'question', 'encourage'];
    private const FACT_KINDS = [
        'side_to_move', 'in_check', 'checkmate', 'stalemate', 'insufficient_material', 'draw',
        'mate_in_one', 'capture_unanswered', 'check_available', 'quiet_position'
    ];
    private const FACT_SOURCES = ['chessjs', 'stockfish', 'lesson'];
    private const CONFIDENCE = ['exact', 'qualified', 'advisory'];
    private const CONTEXT_ID_RE = '/\Actx-[0-9a-z]+-[0-9a-f]{8}\z/';
    private const FEN_RE = '/\A(?:[pnbrqkPNBRQK1-8]+\/){7}[pnbrqkPNBRQK1-8]+ [bw] ' .
        '(?:[KQkq]{1,4}|-) (?:-|[a-h][36]) (?:0|[1-9][0-9]*) (?:0|[1-9][0-9]*)\z/';

    /**
     * Shared length policy with public/js/tutor/TeachingContext.js (P2-F):
     * a Unicode character cap plus a separate UTF-8 byte cap, so a text the
     * browser accepts is never rejected server-side. Implemented with
     * strlen/preg only — deliberately no mbstring dependency (P1-E).
     */
    private const QUESTION_MAX_CHARS = 200;
    private const QUESTION_MAX_BYTES = 600;
    private const FACT_TEXT_MAX_CHARS = 160;
    private const FACT_TEXT_MAX_BYTES = 480;

    /**
     * @return array<string, mixed> validated context (never trust the raw input further)
     * @throws TutorProviderException with CODE_* codes on any violation
     */
    public static function validate(array $input): array
    {
        $expectedKeys = ['schema_version', 'context_id', 'fen', 'mode', 'lesson_id', 'level', 'intent', 'question', 'facts', 'advisory_moves', 'engine'];
        $unknown = array_diff(array_keys($input), $expectedKeys);
        if ($unknown !== []) {
            throw new TutorProviderException('context_schema_unknown_keys', 400, 'unknown keys: ' . implode(',', $unknown));
        }
        if (($input['schema_version'] ?? null) !== 1) {
            throw new TutorProviderException('context_schema_version', 400, 'unsupported schema_version');
        }
        if (!is_string($input['context_id'] ?? null) || preg_match(self::CONTEXT_ID_RE, $input['context_id']) !== 1) {
            throw new TutorProviderException('context_id', 400, 'malformed context id');
        }
        $fen = $input['fen'] ?? null;
        if (!is_string($fen) || strlen($fen) > 120 || preg_match(self::FEN_RE, $fen) !== 1) {
            throw new TutorProviderException('context_fen', 400, 'malformed FEN');
        }
        if (!is_string($input['mode'] ?? null) || !in_array($input['mode'], self::MODES, true)) {
            throw new TutorProviderException('context_mode', 400, 'unknown mode value');
        }
        if (!is_string($input['level'] ?? null) || !in_array($input['level'], self::LEVELS, true)) {
            throw new TutorProviderException('context_level', 400, 'unknown level value');
        }
        if (!is_string($input['intent'] ?? null) || !in_array($input['intent'], self::INTENTS, true)) {
            throw new TutorProviderException('context_intent', 400, 'unknown intent value');
        }
        $lessonId = $input['lesson_id'] ?? null;
        if ($lessonId !== null && (!is_string($lessonId) || !preg_match('/\A[a-z0-9-]{1,64}\z/', $lessonId))) {
            throw new TutorProviderException('context_lesson', 400, 'malformed lesson id');
        }
        $question = $input['question'] ?? null;
        if (!is_string($question) || $question === ''
            || !self::textWithin($question, self::QUESTION_MAX_CHARS, self::QUESTION_MAX_BYTES)
            || preg_match('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/', $question) === 1
            || preg_match('/<\/?[a-z][^>]*>/i', $question) === 1) {
            throw new TutorProviderException('context_question', 400, 'malformed question');
        }
        $facts = self::validateFacts($input['facts'] ?? null);
        $advisory = self::validateAdvisory($input['advisory_moves'] ?? null);
        $engine = self::validateEngine($input['engine'] ?? null);
        return [
            'schema_version' => 1,
            'context_id' => $input['context_id'],
            'fen' => $fen,
            'mode' => $input['mode'],
            'lesson_id' => $lessonId,
            'level' => $input['level'],
            'intent' => $input['intent'],
            'question' => $question,
            'facts' => $facts,
            'advisory_moves' => $advisory,
            'engine' => $engine
        ];
    }

    /**
     * Optional client-reported engine provenance for the advisory moves.
     * Strictly bounded shape and ranges — and still only what the browser
     * claims: never treated as a server-verified engine result.
     * @return array<string, mixed>|null
     */
    private static function validateEngine(mixed $engine): ?array
    {
        if ($engine === null) {
            return null;
        }
        // Exactly this key set — JSON object key order carries no meaning.
        if (!is_array($engine) || array_is_list($engine)
            || count($engine) !== 3
            || array_diff(array_keys($engine), ['engine', 'depth', 'elapsed_ms']) !== []) {
            throw new TutorProviderException('context_engine', 400, 'engine must be null or {engine, depth, elapsed_ms}');
        }
        $name = $engine['engine'];
        if ($name !== null && (!is_string($name) || $name === '' || strlen($name) > 64
            || preg_match('/[\x00-\x1F\x7F]/', $name) === 1)) {
            throw new TutorProviderException('context_engine', 400, 'engine name malformed');
        }
        $depth = $engine['depth'];
        if ($depth !== null && (!is_int($depth) || $depth < 1 || $depth > 99)) {
            throw new TutorProviderException('context_engine', 400, 'engine depth out of range');
        }
        $elapsedMs = $engine['elapsed_ms'];
        if ($elapsedMs !== null && (!is_int($elapsedMs) || $elapsedMs < 0 || $elapsedMs > 600000)) {
            throw new TutorProviderException('context_engine', 400, 'engine elapsed_ms out of range');
        }
        return $engine;
    }

    /**
     * Unicode character and byte bounds in one policy. The dot matches one
     * code point under /u; input already survived json_decode, so the UTF-8
     * is well-formed and preg cannot fail here — a false return still fails
     * closed.
     */
    private static function textWithin(string $text, int $maxChars, int $maxBytes): bool
    {
        if (strlen($text) > $maxBytes) {
            return false;
        }
        $chars = preg_match_all('/./us', $text);
        return is_int($chars) && $chars <= $maxChars;
    }

    private static function validateFacts(mixed $facts): array
    {
        if (!is_array($facts)) {
            throw new TutorProviderException('context_facts', 400, 'facts must be an array');
        }
        if (count($facts) > 10) {
            throw new TutorProviderException('context_facts', 400, 'too many facts');
        }
        $ids = [];
        $i = 0;
        foreach ($facts as $fact) {
            if (!is_array($fact) || !is_string($fact['id'] ?? null) || !is_string($fact['kind'] ?? null)
                || !is_string($fact['text'] ?? null) || !is_string($fact['source'] ?? null)
                || !is_string($fact['confidence'] ?? null)) {
                throw new TutorProviderException('context_facts', 400, 'fact fields must be strings');
            }
            if ($fact['id'] !== 'f' . (++$i)) {
                throw new TutorProviderException('context_facts', 400, 'fact ids must be sequential');
            }
            if (!in_array($fact['kind'], self::FACT_KINDS, true)) {
                throw new TutorProviderException('context_facts', 400, 'unknown fact kind');
            }
            if (!in_array($fact['source'], self::FACT_SOURCES, true)) {
                throw new TutorProviderException('context_facts', 400, 'unknown fact source');
            }
            if (!in_array($fact['confidence'], self::CONFIDENCE, true)) {
                throw new TutorProviderException('context_facts', 400, 'unknown confidence');
            }
            if (!self::textWithin($fact['text'], self::FACT_TEXT_MAX_CHARS, self::FACT_TEXT_MAX_BYTES)
                || preg_match('/[<>]/', $fact['text']) === 1
                || preg_match('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/', $fact['text']) === 1) {
                throw new TutorProviderException('context_facts', 400, 'fact text malformed');
            }
            $ids[] = $fact['id'];
        }
        return $facts;
    }

    private static function validateAdvisory(mixed $advisory): array
    {
        if (!is_array($advisory)) {
            throw new TutorProviderException('context_advisory', 400, 'advisory_moves must be an array');
        }
        if (count($advisory) > 3) {
            throw new TutorProviderException('context_advisory', 400, 'too many advisory moves');
        }
        $i = 0;
        foreach ($advisory as $move) {
            if (!is_array($move) || !is_string($move['id'] ?? null) || !is_string($move['uci'] ?? null)
                || !is_string($move['san'] ?? null) || !is_array($move['continuation'] ?? null)
                || $move['id'] !== 'm' . (++$i)) {
                throw new TutorProviderException('context_advisory', 400, 'advisory move fields malformed');
            }
            if (($move['source'] ?? '') !== 'stockfish' || ($move['confidence'] ?? '') !== 'advisory') {
                throw new TutorProviderException('context_advisory', 400, 'advisory moves must be advisory');
            }
            foreach ($move['continuation'] as $san) {
                if (!is_string($san) || strlen($san) > 12) {
                    throw new TutorProviderException('context_advisory', 400, 'continuation SAN malformed');
                }
            }
        }
        return $advisory;
    }
}
