<?php
declare(strict_types=1);

/**
 * Test-only fake for OpenRouter's HTTP layer. scripts/tutor-smoke.sh points
 * CHESSTUTOR_TEST_TRANSPORT at this file so the configured-credential path
 * runs with ZERO outbound network calls: it answers every request from the
 * request body alone, returning a strict structured reply bound to the exact
 * context id the generated schema demanded. Behaviour coverage for timeouts,
 * 429/503, malformed JSON and hallucinated ids stays in the pure PHP unit
 * suite with injected transports.
 */
require_once dirname(__DIR__, 2) . '/src/OpenRouterClient.php';

return function (string $url, string $body, array $headers, int $timeout): TutorHttpResult {
    $decoded = json_decode($body, true);
    $contextId = $decoded['response_format']['json_schema']['schema']
        ['properties']['context_id']['enum'][0] ?? 'ctx-0-unknown';
    // The teaching context rides fenced in the user message; mirror what a
    // well-behaved model would choose from it.
    $facts = [];
    $moves = [];
    if (preg_match('/```(.*?)```/s', (string)($decoded['messages'][1]['content'] ?? ''), $match)) {
        $contextData = json_decode(trim($match[1]), true);
        $facts = array_column($contextData['client_reported_facts'] ?? [], 'id');
        $moves = array_column($contextData['advisory_moves'] ?? [], 'id');
    }
    $reply = json_encode([
        'schema_version' => 1,
        'context_id' => $contextId,
        'style' => 'encouraging',
        'selected_fact_ids' => array_slice($facts, 0, 1),
        'suggested_move_ids' => array_slice($moves, 0, 1),
        'question_id' => '',
        'next_action' => empty($moves) ? 'keep_exploring' : 'look_for_threat'
    ]);
    // M4.3.2: report a plausible small usage total so budget settlement in
    // the smoke run exercises the charge-actual path (null usage in unit
    // tests covers the conservative worst-case retention instead).
    $content = json_encode([
        'model' => 'fake/offline-transport',
        'choices' => [['message' => ['content' => $reply], 'finish_reason' => 'stop']],
        'usage' => ['total_tokens' => 320]
    ]);
    return new TutorHttpResult(true, 200, $content);
};
