<?php
declare(strict_types=1);

/**
 * Offline unit tests for the OpenRouter client's transport layer and the
 * safe provider-error mapping. The HTTP transport is injected, so no test
 * here ever reaches the network — a real key in config/config.php stays
 * untouched.
 */

require_once __DIR__ . '/../src/OpenRouterClient.php';
require_once __DIR__ . '/../src/AppConfig.php';

const FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

function clientWith(callable $transport, string $model = 'openrouter/free', int $timeout = 55): OpenRouterClient
{
    return new OpenRouterClient('test-key', $model, $timeout, $transport);
}

function okBody(string $content): string
{
    return json_encode([
        'choices' => [['message' => ['content' => $content]]]
    ], JSON_THROW_ON_ERROR);
}

t('a successful provider reply is extracted verbatim (within size limits)', function () {
    $transport = fn(): TutorHttpResult => new TutorHttpResult(true, 200, okBody('A useful reply.'));
    $client = clientWith($transport);
    check($client->explain(FEN, 'e4', 'hi') === 'A useful reply.', 'expected the plain content');
});

t('curl timeouts surface as typed, user-safe timeout message', function () {
    $transport = fn(): TutorHttpResult => new TutorHttpResult(false, 0, '', CURLE_OPERATION_TIMEDOUT);
    try {
        clientWith($transport)->explain(FEN, 'e4', 'hi');
        check(false, 'timeout must throw');
    } catch (TutorProviderException $e) {
        check($e->errorCode === TutorProviderException::CODE_TIMEOUT, 'timeout code expected');
        check($e->clientMessage() !== $e->getMessage(), 'internal detail must not be the client message');
        check(str_contains($e->clientMessage(), 'timed out'), 'client message must mention timing');
        check($e->httpStatus === 504, 'timeout maps to 504');
    }
});

t('generic curl transport failures map to unreachable', function () {
    $transport = fn(): TutorHttpResult => new TutorHttpResult(false, 0, '', 6);
    try {
        clientWith($transport)->explain(FEN, 'e4', 'hi');
        check(false, 'curl failure must throw');
    } catch (TutorProviderException $e) {
        check($e->errorCode === TutorProviderException::CODE_UNREACHABLE, 'unreachable code expected');
    }
});

t('HTTP 429 maps to the rate-limit message and status', function () {
    $transport = fn(): TutorHttpResult => new TutorHttpResult(false, 429, '{"error":{"code":429}}');
    try {
        clientWith($transport)->explain(FEN, 'e4', 'hi');
        check(false, '429 must throw');
    } catch (TutorProviderException $e) {
        check($e->errorCode === TutorProviderException::CODE_RATE_LIMITED, 'rate-limit code expected');
        check($e->httpStatus === 429, 'rate-limit status preserved');
        check($e->getMessage() !== $e->clientMessage(), 'raw provider body never surfaces');
    }
});

t('HTTP 503 maps to the no-free-provider message for free routers', function () {
    $transport = fn(): TutorHttpResult => new TutorHttpResult(false, 503, '{"error":{}}');
    try {
        clientWith($transport)->explain(FEN, 'e4', 'hi');
        check(false, '503 must throw');
    } catch (TutorProviderException $e) {
        check($e->errorCode === TutorProviderException::CODE_NO_PROVIDER, 'no-provider code expected');
        check(str_contains($e->clientMessage(), 'No tutor provider'), 'client message is the allowlisted one');
    }
});

t('HTTP 500 maps to a generic client-facing failure, never leaking the body', function () {
    $transport = fn(): TutorHttpResult => new TutorHttpResult(
        false,
        500,
        '{"error":{"message":"SECRET internal detail"}}'
    );
    try {
        clientWith($transport)->explain(FEN, 'e4', 'hi');
        check(false, '500 must throw');
    } catch (TutorProviderException $e) {
        check($e->errorCode === TutorProviderException::CODE_REQUEST_FAILED, 'fallback code expected');
        check(!str_contains($e->clientMessage(), 'SECRET'), 'internal body must not reach the client message');
        check(str_contains($e->getMessage(), 'SECRET'), 'internal message kept for the log');
    }
});

t('malformed provider JSON is rejected with the bad-response code', function () {
    $transport = fn(): TutorHttpResult => new TutorHttpResult(true, 200, 'not json at all');
    try {
        clientWith($transport)->explain(FEN, 'e4', 'hi');
        check(false, 'bad JSON must throw');
    } catch (TutorProviderException $e) {
        check($e->errorCode === TutorProviderException::CODE_BAD_RESPONSE, 'bad-response code expected');
    }
});

t('empty content and control characters are both rejected', function () {
    $empty = clientWith(fn(): TutorHttpResult => new TutorHttpResult(true, 200, okBody('   ')));
    try {
        $empty->explain(FEN, 'e4', 'hi');
        check(false, 'empty content must throw');
    } catch (TutorProviderException $e) {
        check($e->errorCode === TutorProviderException::CODE_BAD_RESPONSE, 'empty content is a bad response');
    }
    $dirty = clientWith(fn(): TutorHttpResult => new TutorHttpResult(true, 200, okBody("bad\x01content")));
    try {
        $dirty->explain(FEN, 'e4', 'hi');
        check(false, 'control characters must throw');
    } catch (TutorProviderException $e) {
        check($e->errorCode === TutorProviderException::CODE_BAD_RESPONSE, 'dirty content is a bad response');
    }
});

t('internal exception text never leaks through any client code path', function () {
    foreach ([
        TutorProviderException::CODE_TIMEOUT,
        TutorProviderException::CODE_UNREACHABLE,
        TutorProviderException::CODE_RATE_LIMITED,
        TutorProviderException::CODE_NO_PROVIDER,
        TutorProviderException::CODE_BAD_RESPONSE,
        TutorProviderException::CODE_REQUEST_FAILED,
    ] as $code) {
        $clientMessage = (new TutorProviderException($code, 500, 'PRIVATE internal detail ' . uniqid()))->clientMessage();
        check(!str_contains($clientMessage, 'PRIVATE'), "code {$code} leaked internal detail");
        check($clientMessage !== '', "code {$code} must map to a non-empty message");
    }
    // and the endpoint's unknown-throwable fallback stays generic:
    $generic = 'The AI tutor could not respond. Please try again later.';
    check((new TutorProviderException('made_up_code', 500))->clientMessage() === $generic,
        'unknown codes fall back to the generic message');
});

t('hybrid reasoning models get an explicit thinking cap and a budget above it (P0 regression)', function () {
    $seen = [];
    $client = clientWith(function (string $url, string $body) use (&$seen): TutorHttpResult {
        $seen = json_decode($body, true);
        return new TutorHttpResult(true, 200, okBody('Short useful reply.'));
    });
    $client->explain(FEN, 'e4', 'hi');
    check(($seen['reasoning']['max_tokens'] ?? null) === 1024, 'reasoning thinking is capped');
    check($seen['max_tokens'] >= 1344, 'total output budget must exceed the reasoning cap plus visible answer');

    require_once __DIR__ . '/../src/Tutor/OpenRouterProvider.php';
    require_once __DIR__ . '/../src/Tutor/TutorProvider.php';
    $providerSeen = [];
    $provider = new OpenRouterProvider('test-key', 'test/model', 55, function (string $url, string $body) use (&$providerSeen): TutorHttpResult {
        $providerSeen = json_decode($body, true);
        $reply = json_encode([
            'schema_version' => 1, 'context_id' => 'ctx-1-2a3b4c5d', 'style' => 'direct',
            'selected_fact_ids' => [], 'suggested_move_ids' => [],
            'question_id' => '', 'next_action' => 'keep_exploring'
        ]);
        return new TutorHttpResult(true, 200, json_encode(['choices' => [['message' => ['content' => $reply]]]]));
    });
    $provider->complete([['role' => 'user', 'content' => 'x']], ['type' => 'object']);
    check(($providerSeen['reasoning']['max_tokens'] ?? null) === 1024, 'provider thinking is capped');
    check($providerSeen['max_tokens'] >= 2048, 'provider output budget exceeds the reasoning cap');
});

t('reasoning that starves the visible answer is reported as truncation, not silently accepted', function () {
    // finish_reason "length" with no content: the model spent the whole
    // output budget thinking (docs: reasoning tokens count against max_tokens).
    $starved = new TutorHttpResult(true, 200, json_encode([
        'choices' => [['message' => ['content' => ''], 'finish_reason' => 'length']],
        'usage' => ['completion_tokens_details' => ['reasoning_tokens' => 320]]
    ]));
    $client = clientWith(fn(): TutorHttpResult => $starved);
    try {
        $client->explain(FEN, 'e4', 'hi');
        check(false, 'a starved reply must throw');
    } catch (TutorProviderException $e) {
        check($e->errorCode === TutorProviderException::CODE_BAD_RESPONSE, 'starved reply is a bad response');
        check(str_contains($e->getMessage(), 'finish_reason'), 'server log explains the actual cause');
    }

    require_once __DIR__ . '/../src/Tutor/OpenRouterProvider.php';
    require_once __DIR__ . '/../src/Tutor/TutorProvider.php';
    $cut = new TutorHttpResult(true, 200, json_encode([
        'choices' => [['message' => ['content' => '{"schema_version":1,"style":'], 'finish_reason' => 'length']]
    ]));
    $provider = new OpenRouterProvider('test-key', 'test/model', 55, fn(): TutorHttpResult => $cut);
    try {
        $provider->complete([['role' => 'user', 'content' => 'x']], ['type' => 'object']);
        check(false, 'a truncated reply must throw');
    } catch (TutorProviderException $e) {
        check($e->errorCode === TutorProviderException::CODE_BAD_RESPONSE, 'truncated reply is a bad response');
        check(str_contains($e->getMessage(), 'finish_reason'), 'server log names the truncation signal');
    }
});

t('syntactically valid content still fails closed when the provider reports a length finish (P3-H)', function () {
    require_once __DIR__ . '/../src/Tutor/OpenRouterProvider.php';
    require_once __DIR__ . '/../src/Tutor/TutorProvider.php';
    // A lucky parse boundary must not be mistaken for a complete reply.
    $validButCut = json_encode(['choices' => [[
        'message' => ['content' => '{"schema_version":1,"context_id":"ctx-1-2a3b4c5d","style":"direct","selected_fact_ids":["f1"],"suggested_move_ids":[],"question_id":"","next_action":"keep_exploring"}'],
        'finish_reason' => 'length'
    ]]]);
    $suspicious = new TutorHttpResult(true, 200, $validButCut);
    $provider = new OpenRouterProvider('test-key', 'test/model', 55, fn(): TutorHttpResult => $suspicious);
    try {
        $provider->complete([['role' => 'user', 'content' => 'x']], ['type' => 'object']);
        check(false, 'a length finish must never be accepted as complete');
    } catch (TutorProviderException $e) {
        check($e->errorCode === TutorProviderException::CODE_BAD_RESPONSE, 'length finish fails closed');
        check(str_contains($e->getMessage(), 'truncated'), 'the log classifies it as truncation');
    }
});
