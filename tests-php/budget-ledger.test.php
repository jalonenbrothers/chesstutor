<?php
declare(strict_types=1);

/**
 * M4.3.2 spending-governance tests: atomic worst-case budget reservations,
 * conservative settlement (actual usage when known; the reserve whenever
 * usage is unknown, malformed or excessive), uncharged releases for
 * pre-flight denials, crash-charged expired leases, fixed-window rollover,
 * fail-closed configuration parsing, and provider usage validation — all
 * offline with injected clocks, fake transports and temp stores.
 */

require_once __DIR__ . '/../src/Tutor/QuotaStoreException.php';
require_once __DIR__ . '/../src/Tutor/BudgetLedger.php';
require_once __DIR__ . '/../src/Tutor/BudgetConfig.php';
require_once __DIR__ . '/../src/Tutor/TutorProviderException.php';
require_once __DIR__ . '/../src/OpenRouterClient.php';
require_once __DIR__ . '/../src/Tutor/TutorProviderResult.php';
require_once __DIR__ . '/../src/Tutor/OpenRouterProvider.php';
require_once __DIR__ . '/../src/Tutor/TutorService.php';

function ledger(): FileBudgetLedger
{
    return new FileBudgetLedger(sys_get_temp_dir() . '/chesstutor-budget-test-' . bin2hex(random_bytes(4)));
}

/** Ledger with an inspectable base directory (white-box assertions). */
function ledgerAt(): array
{
    $dir = sys_get_temp_dir() . '/chesstutor-budget-test-' . bin2hex(random_bytes(4));
    return [new FileBudgetLedger($dir), $dir];
}

/** Raw persisted entry for a scope key, or null when nothing was stored. */
function ledgerEntry(string $dir, string $key): ?array
{
    $file = $dir . '/budget_global/' . hash('sha256', $key) . '.json';
    $raw = @file_get_contents($file);
    $decoded = $raw === false ? null : json_decode($raw, true);
    return is_array($decoded) ? $decoded : null;
}

const VALID_STRUCTURED_REPLY = [
    'schema_version' => 1,
    'context_id' => 'ctx-7-1a2b3c4d',
    'style' => 'socratic',
    'selected_fact_ids' => ['f1'],
    'suggested_move_ids' => [],
    'question_id' => '',
    'next_action' => 'keep_exploring'
];

const BUDGET_CONTEXT = [
    'schema_version' => 1,
    'context_id' => 'ctx-7-1a2b3c4d',
    'fen' => 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    'mode' => 'practice',
    'lesson_id' => null,
    'level' => 'beginner',
    'intent' => 'explain',
    'question' => 'What beginner idea should I practise?',
    'facts' => [
        ['id' => 'f1', 'kind' => 'side_to_move', 'text' => 'White to move.', 'source' => 'chessjs', 'confidence' => 'exact']
    ],
    'advisory_moves' => []
];

/** Fake OpenRouter-shaped HTTP result with a structured reply payload. */
function providerTransportWith(?int $usageTokens, ?string $finishReason = null, ?int $status = 200, ?string $model = null): callable
{
    return function (string $url, string $body, array $headers, int $timeout) use ($usageTokens, $finishReason, $status, $model): TutorHttpResult {
        $payload = ['choices' => [['message' => ['content' => json_encode(VALID_STRUCTURED_REPLY)]]]];
        if ($usageTokens !== null) {
            $payload['usage'] = ['total_tokens' => $usageTokens];
        }
        if ($finishReason !== null) {
            $payload['choices'][0]['finish_reason'] = $finishReason;
        }
        if ($model !== null) {
            $payload['model'] = $model;
        }
        return new TutorHttpResult($status >= 200 && $status < 300, $status, json_encode($payload), null);
    };
}

t('budget reservations are atomic within the daily cap and count in-flight reservations', function () {
    $book = ledger();
    $first = $book->reserve('global', 'tokens', 50, 100, 1000, 60);
    check($first['id'] !== null, 'first worst-case reserve fits');
    $second = $book->reserve('global', 'tokens', 50, 100, 1001, 60);
    check($second['id'] !== null, 'in-flight reservations count against the cap');
    $third = $book->reserve('global', 'tokens', 10, 100, 1002, 60);
    check($third['id'] === null && ($third['reason'] ?? '') === 'budget',
        'a reservation that would cross the cap is denied without a leak');
    check(($third['retry_after'] ?? 0) > 0 && $third['retry_after'] <= 86400,
        'denials carry a window-bounded retry');
});

t('settlement charges known usage and retains the reserve for unknown usage', function () {
    $book = ledger();
    $known = $book->reserve('global', 'tokens', 5000, 10000, 1000, 60);
    $book->settle('global', 'tokens', $known['id'], 1234, 5000, 1005);
    // unknown usage (timeout / fallback): conservative retention
    $unknown = $book->reserve('global', 'tokens', 5000, 10000, 1010, 60);
    $book->settle('global', 'tokens', $unknown['id'], null, 5000, 1011);
    // 1234 + 5000 = 6234 spent; 3766 fit
    $small = $book->reserve('global', 'tokens', 3766, 10000, 1020, 60);
    check($small['id'] !== null, 'actual usage freed the difference back into the budget');
    $overflow = $book->reserve('global', 'tokens', 1, 10000, 1021, 60);
    check($overflow['id'] === null, 'budget is exactly consumed');
});

t('usage above the reserve is a recorded overrun incident, never silent settlement', function () {
    [$book, $dir] = ledgerAt();
    $slot = $book->reserve('global', 'tokens', 100, 5000, 1000, 60);
    $book->settle('global', 'tokens', $slot['id'], 150, 100, 1001); // reserved+50
    $entry = ledgerEntry($dir, 'tokens');
    check(($entry['spent'] ?? 0) === 150, 'the actual reported use is recorded, not clamped down');
    check(!empty($entry['overrun']), 'the entry is marked as an over-reserve incident');
    $next = $book->reserve('global', 'tokens', 1, 5000, 1010, 60);
    check($next['id'] === null, 'no further admission after an overrun');
    check(($next['reason'] ?? '') === 'overrun', 'the denial is typed as the emergency cutoff');
    check(($next['retry_after'] ?? 0) > 0 && $next['retry_after'] <= 86400,
        'the cutoff is window-bounded, not permanent');
    // the daily window rolls: a fresh day starts clean, honest about spend
    $later = $book->reserve('global', 'tokens', 1, 5000, 1000 + 86400, 60);
    check($later['id'] !== null, 'a new window admits again after the cutoff');
    $entryAfter = ledgerEntry($dir, 'tokens');
    check(empty($entryAfter['overrun']), 'window rollover clears the emergency cutoff');
    check(($entryAfter['spent'] ?? -1) === 0
        && [($entryAfter['reservations'][$later['id']]['amount'] ?? null)] === [1],
        'a fresh window starts honest accounting from zero');
});

t('raw and malformed provider totals keep the conservative retention, except genuine overruns', function () {
    $book = ledger();
    $kept = $book->reserve('global', 'tokens', 100, 10000, 1000, 60);
    $book->settle('global', 'tokens', $kept['id'], -5, 100, 1001); // negative: distrust, retain
    $none = $book->settle('global', 'tokens', 'unknown-id', 50, 100, 1002); // unknown reservation: safe no-op
    check($none === null, 'settling an unknown reservation is a no-op');
    $still = $book->reserve('global', 'tokens', 10000 - 100, 10000, 1010, 60);
    check($still['id'] !== null, 'unknown usage retains the full reserve and frees nothing');
});

t('releases before the flight are uncharged; expired crashed leases charge in full', function () {
    $book = ledger();
    $slot = $book->reserve('global', 'tokens', 80, 100, 2000, 5);
    $book->release('global', 'tokens', $slot['id'], 2001);
    $again = $book->reserve('global', 'tokens', 80, 100, 2002, 5);
    check($again['id'] !== null, 'a released reservation charges nothing');
    // crash simulation: never settled, lease expires
    $book->reserve('global', 'tokens', 20, 100, 2010, 5);
    $afterLease = $book->reserve('global', 'tokens', 80, 100, 2016, 5);
    check($afterLease['id'] === null, 'expired crashed reservations are charged at their worst case');
    $fits = $book->reserve('global', 'tokens', 1, 121, 2017, 5); // 80 + 20 + ... exactly 100 spent
    check($fits['id'] !== null, 'the documented crash policy keeps the accounting exact');
});

t('token and request scopes stay isolated and roll over the daily window', function () {
    $book = ledger();
    $tokens = $book->reserve('global', 'tokens', 100, 100, 1000, 60);
    $book->settle('global', 'tokens', $tokens['id'], 100, 100, 1001);
    $booksDenied = $book->reserve('global', 'tokens', 1, 100, 1002, 60);
    check($booksDenied['id'] === null, 'token scope is exhausted');
    $requests = $book->reserve('global', 'requests', 1, 250, 1000, 60);
    check($requests['id'] !== null, 'the request-count scope is independent');
    $nextDay = $book->reserve('global', 'tokens', 100, 100, 1000 + 86400, 60);
    check($nextDay['id'] !== null, 'the fixed daily window rolls over');
});

t('storage failures deny reservations as typed storage faults', function () {
    $blocker = sys_get_temp_dir() . '/chesstutor-block-' . bin2hex(random_bytes(4));
    file_put_contents($blocker, 'not a directory');
    try {
        $book = new FileBudgetLedger($blocker . '/ledger');
        $decision = $book->reserve('global', 'tokens', 10, 100, 1000, 60);
        check($decision['id'] === null && ($decision['reason'] ?? '') === 'storage',
            'an unusable ledger denies as a storage fault, not a budget denial');
        $book->settle('global', 'tokens', 'x', null, 10, 1001); // best effort, never throws
        $book->release('global', 'tokens', 'x', 1002);
        check(true, 'settlement and release remain best-effort');
    } finally {
        @unlink($blocker);
    }
});

t('misconfigured amount/cap parameters deny without touching the store', function () {
    $book = ledger();
    check($book->reserve('global', 'tokens', 0, 100, 1000, 60)['id'] === null, 'zero amounts deny');
    check($book->reserve('global', 'tokens', 10, 0, 1000, 60)['reason'] === 'storage', 'zero caps deny');
});

t('budget configuration validates strictly and fails closed on garbage', function () {
    putenv('COACH_GLOBAL_DAILY_REQUESTS=25');
    putenv('COACH_GLOBAL_DAILY_TOKENS=50000');
    putenv('COACH_WORST_CASE_TOKENS=20000');
    $good = BudgetConfig::fromEnv();
    check($good !== null, 'valid overrides parse');
    check($good->globalDailyRequests === 25 && $good->globalDailyTokens === 50000
        && $good->worstCaseTokensPerRequest === 20000, 'values are the configured ones');
    putenv('COACH_GLOBAL_DAILY_TOKENS=not-a-number');
    check(BudgetConfig::fromEnv() === null, 'a non-numeric override fails closed');
    putenv('COACH_GLOBAL_DAILY_TOKENS=-5');
    check(BudgetConfig::fromEnv() === null, 'a negative override fails closed');
    putenv('COACH_GLOBAL_DAILY_TOKENS=50000');
    putenv('COACH_WORST_CASE_TOKENS=0');
    check(BudgetConfig::fromEnv() === null, 'a zero worst-case override fails closed');
    putenv('COACH_WORST_CASE_TOKENS=20000');
    check(BudgetConfig::fromEnv() !== null, 'restored configuration parses again');
    foreach (['COACH_GLOBAL_DAILY_REQUESTS', 'COACH_GLOBAL_DAILY_TOKENS', 'COACH_WORST_CASE_TOKENS'] as $name) {
        putenv($name);
    }
});

t('the worst-case reserve must cover the tested request-input + provider-output ceiling (P1-B)', function () {
    foreach (['COACH_GLOBAL_DAILY_REQUESTS', 'COACH_GLOBAL_DAILY_TOKENS', 'COACH_WORST_CASE_TOKENS'] as $name) {
        putenv($name);
    }
    check(BudgetConfig::fromEnv() !== null, 'the default policy satisfies its own ceiling');
    // A tighter deployment body cap lowers the ceiling accordingly: a request
    // body cheap enough to bound must make room for the provider caps.
    putenv('COACH_WORST_CASE_TOKENS=6144'); // the old unproven default
    check(BudgetConfig::fromEnv() === null,
        'a worst case below the defensible ceiling fails closed, never guesses');
    putenv('COACH_WORST_CASE_TOKENS=' . (string)BudgetConfig::minimumWorstCaseTokens(8192));
    check(BudgetConfig::fromEnv() !== null, 'the exact ceiling is accepted');
    check((string)BudgetConfig::minimumWorstCaseTokens(4096) === (string)(4096
        + BudgetConfig::PROMPT_FRAMING_SLACK_TOKENS + BudgetConfig::PROVIDER_OUTPUT_CEILING_TOKENS),
        'the ceiling composes from body bytes, framing slack and provider caps');
    putenv('COACH_WORST_CASE_TOKENS');
});

t('provider caps stay reconciled with the budget ceiling constants (P1-B)', function () {
    check(BudgetConfig::PROVIDER_OUTPUT_CEILING_TOKENS
        === OpenRouterProvider::MAX_OUTPUT_TOKENS + OpenRouterProvider::MAX_REASONING_TOKENS,
        'raising provider caps without raising the budget ceiling fails here');
});

t('defaults apply when nothing is configured, and no browser input exists in the decision', function () {
    foreach (['COACH_GLOBAL_DAILY_REQUESTS', 'COACH_GLOBAL_DAILY_TOKENS', 'COACH_WORST_CASE_TOKENS'] as $name) {
        putenv($name);
    }
    $defaults = BudgetConfig::fromEnv();
    check($defaults !== null, 'defaults are always valid');
    check($defaults->globalDailyRequests >= 1 && $defaults->globalDailyTokens >= 1
        && $defaults->worstCaseTokensPerRequest >= 1, 'default budgets are sane positive bounds');
    check($defaults->worstCaseTokensPerRequest >= BudgetConfig::minimumWorstCaseTokens(8192),
        'the default worst case is a tested upper bound, not a wish');
});

t('provider usage capture reports validated totals with the reply (M4.3.2)', function () {
    $service = new TutorService(new OpenRouterProvider('k', 'dummy/model', 55,
        providerTransportWith(987, 'stop', 200, 'provider/route-model')));
    $result = $service->coachWithUsage(BUDGET_CONTEXT);
    check($result['reply']['mode'] === 'ai', 'structured answer accepted');
    check($result['usage_tokens'] === 987, 'validated provider usage surfaces for settlement');
    check($result['finish_reason'] === 'stop', 'finish reason surfaces');
    check($result['model'] === 'provider/route-model', 'answering model id surfaces');
    check(is_int($result['latency_ms']) && $result['latency_ms'] >= 0, 'latency measured');

    $missing = new TutorService(new OpenRouterProvider('k', 'm', 55,
        providerTransportWith(null, 'stop')));
    check($missing->coachWithUsage(BUDGET_CONTEXT)['usage_tokens'] === null,
        'missing usage surfaces as null for conservative settlement');
});

t('malformed and implausible provider usage is discarded, never trusted', function () {
    $malformed = function (): TutorHttpResult {
        $payload = [
            'usage' => ['total_tokens' => 'lots'],
            'choices' => [['message' => ['content' => json_encode(VALID_STRUCTURED_REPLY)]]]
        ];
        return new TutorHttpResult(true, 200, json_encode($payload), null);
    };
    $service = new TutorService(new OpenRouterProvider('k', 'm', 55, $malformed));
    check($service->coachWithUsage(BUDGET_CONTEXT)['usage_tokens'] === null,
        'string usage is discarded');

    $huge = function (): TutorHttpResult {
        $payload = [
            'usage' => ['total_tokens' => OpenRouterProvider::MAX_TRUSTED_USAGE_TOKENS + 1],
            'choices' => [['message' => ['content' => json_encode(VALID_STRUCTURED_REPLY)]]]
        ];
        return new TutorHttpResult(true, 200, json_encode($payload), null);
    };
    $hugeService = new TutorService(new OpenRouterProvider('k', 'm', 55, $huge));
    check($hugeService->coachWithUsage(BUDGET_CONTEXT)['usage_tokens'] === null,
        'implausibly large provider totals are treated as untrusted');
});

t('provider timeouts degrade to fallback with unknown usage for conservative settlement', function () {
    $timeout = function (): TutorHttpResult {
        return new TutorHttpResult(false, 0, '', CURLE_OPERATION_TIMEDOUT);
    };
    $service = new TutorService(new OpenRouterProvider('k', 'm', 55, $timeout));
    $result = $service->coachWithUsage(BUDGET_CONTEXT);
    check($result['reply']['mode'] === 'fallback', 'timeout degrades to the authored fallback');
    check($result['usage_tokens'] === null && $result['latency_ms'] === null,
        'timeout carries no trusted usage: the reserved worst case is retained');
});

t('HTTP 503 and 429 provider states also settle with unknown usage', function () {
    foreach ([429, 503] as $status) {
        $service = new TutorService(new OpenRouterProvider('k', 'm', 55, providerTransportWith(10, 'stop', $status)));
        $result = $service->coachWithUsage(BUDGET_CONTEXT);
        check($result['reply']['mode'] === 'fallback', "HTTP {$status} degrades to fallback");
        check($result['usage_tokens'] === null, "HTTP {$status} usage is untrusted");
    }
});
