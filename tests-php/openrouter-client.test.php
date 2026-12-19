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
