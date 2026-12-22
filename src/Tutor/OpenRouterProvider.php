<?php
declare(strict_types=1);

require_once __DIR__ . '/../OpenRouterClient.php';
require_once __DIR__ . '/TutorProvider.php';
require_once __DIR__ . '/TutorProviderException.php';

/**
 * OpenRouter-backed tutor provider. Mirrors the request through a strict
 * json_schema (with require_parameters so auto-routing only picks compliant
 * endpoints) and decodes the structured answer. Anything the provider says
 * beyond the schema is discarded server-side by TutorReplyValidator.
 */
final class OpenRouterProvider implements TutorProvider
{
    /**
     * Output budgets for hybrid reasoning models. Reasoning tokens count
     * against the total, and router routes (Together, Wafer, …) may IGNORE
     * reasoning.max_tokens and think until the whole budget is consumed —
     * observed live on deepseek-flash. The total must therefore also be
     * generous headroom; max_tokens is a cap, not a target, so well-behaved
     * answers still stop early and cost the same.
     */
    public const MAX_OUTPUT_TOKENS = 2048;
    /** Thinking cap for routes that honour reasoning.max_tokens. */
    public const MAX_REASONING_TOKENS = 1024;

    private readonly mixed $transport;

    public function __construct(
        private readonly string $key,
        private readonly string $model,
        int $timeoutSeconds,
        ?callable $transport = null
    ) {
        // Aligned deadlines (M4.3.1.1 P1-D): the transport runs at most as
        // long as the effective deadline the endpoint used to size the PHP
        // wall clock and the in-flight lease.
        $this->timeoutSeconds = max(OpenRouterClient::MIN_TIMEOUT_SECONDS,
            min(OpenRouterClient::MAX_TIMEOUT_SECONDS, $timeoutSeconds));
        // Production gets the real cURL transport; tests inject a fake.
        $this->transport = $transport ?? $this->defaultTransport();
    }

    private readonly int $timeoutSeconds;

    /** @return callable(string $url, string $body, array<int, string> $headers, int $timeout): TutorHttpResult */
    private function defaultTransport(): callable
    {
        return function (string $url, string $body, array $headers, int $timeout): TutorHttpResult {
            $handle = curl_init($url);
            curl_setopt_array($handle, [
                CURLOPT_POST => true,
                CURLOPT_POSTFIELDS => $body,
                CURLOPT_HTTPHEADER => $headers,
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_CONNECTTIMEOUT => 10,
                CURLOPT_TIMEOUT => $timeout,
            ]);
            $response = curl_exec($handle);
            $status = (int)curl_getinfo($handle, CURLINFO_HTTP_CODE);
            $curlError = $response === false ? (int)curl_errno($handle) : null;
            curl_close($handle);
            return new TutorHttpResult(
                $response !== false && $status >= 200 && $status < 300,
                $status,
                is_string($response) ? $response : '',
                $curlError
            );
        };
    }

    /**
     * @param array<int, array{role: string, content: string}> $messages
     * @param array<string, mixed> $replySchema
     * @return array<string, mixed>
     */
    public function complete(array $messages, array $replySchema): array
    {
        $payload = json_encode([
            'model' => $this->model,
            'stream' => false,
            'temperature' => 0.4,
            // Hybrid reasoning models spend the output budget thinking before
            // the JSON (reasoning tokens count against max_tokens), which
            // truncated structured replies mid-string. Cap the thinking
            // explicitly and keep the total budget well above the cap so the
            // visible reply is never starved.
            'max_tokens' => self::MAX_OUTPUT_TOKENS,
            'reasoning' => ['max_tokens' => self::MAX_REASONING_TOKENS],
            'response_format' => ['type' => 'json_schema', 'json_schema' => [
                'name' => 'tutor_reply',
                'strict' => true,
                'schema' => $replySchema
            ]],
            'provider' => ['require_parameters' => true],
            'messages' => $messages
        ], JSON_THROW_ON_ERROR);

        $headers = [
            'Authorization: Bearer ' . $this->key,
            'Content-Type: application/json',
            'HTTP-Referer: http://localhost:8000',
            'X-Title: Little Grandmaster (local prototype)'
        ];

        $response = ($this->transport)(
            'https://openrouter.ai/api/v1/chat/completions',
            $payload,
            $headers,
            $this->timeoutSeconds
        );

        if ($response->curlError === CURLE_OPERATION_TIMEDOUT) {
            throw new TutorProviderException(
                TutorProviderException::CODE_TIMEOUT,
                504,
                "HTTP request exceeded the {$this->timeoutSeconds}s timeout (model {$this->model})."
            );
        }
        if ($response->curlError !== null) {
            throw new TutorProviderException(TutorProviderException::CODE_UNREACHABLE, 0, 'cURL error ' . $response->curlError);
        }
        if ($response->status === 429) {
            throw new TutorProviderException(TutorProviderException::CODE_RATE_LIMITED, 429, 'HTTP 429.');
        }
        if ($response->status === 503) {
            throw new TutorProviderException(
                TutorProviderException::CODE_NO_PROVIDER,
                503,
                "HTTP 503 for model {$this->model}."
            );
        }
        // Includes "no endpoint supports response_format" style errors for
        // free routers: surfaced as a provider failure, never raw provider text.
        if ($response->status < 200 || $response->status >= 300) {
            throw new TutorProviderException(
                TutorProviderException::CODE_REQUEST_FAILED,
                $response->status,
                "HTTP {$response->status}: " . substr($response->body, 0, 500)
            );
        }
        try {
            $decoded = json_decode($response->body, true, 16, JSON_THROW_ON_ERROR);
        } catch (JsonException $e) {
            throw new TutorProviderException(TutorProviderException::CODE_BAD_RESPONSE, 502, 'Malformed provider JSON.');
        }
        $content = $decoded['choices'][0]['message']['content'] ?? null;
        $finishReason = $decoded['choices'][0]['finish_reason'] ?? null;
        if (!is_string($content) || $content === '') {
            throw new TutorProviderException(
                TutorProviderException::CODE_BAD_RESPONSE,
                502,
                $finishReason === 'length'
                    ? 'Reasoning consumed the output budget before the reply (finish_reason=length).'
                    : 'Provider response without message content.'
            );
        }
        try {
            $reply = json_decode($content, true, 16, JSON_THROW_ON_ERROR);
        } catch (JsonException $e) {
            throw new TutorProviderException(
                TutorProviderException::CODE_BAD_RESPONSE,
                502,
                ($finishReason === 'length'
                    ? 'Structured reply truncated by the provider (finish_reason=length): '
                    : 'Structured reply content was not valid JSON: ') . substr($content, 0, 500)
            );
        }
        // A lucky parse boundary is not a complete reply (P3-H): when the
        // provider itself reports the output was cut, fail closed — the
        // deterministic fallback answers instead of half a model answer.
        if ($finishReason === 'length') {
            throw new TutorProviderException(
                TutorProviderException::CODE_BAD_RESPONSE,
                502,
                'Structured reply was truncated by the provider (finish_reason=length): '
                    . substr($content, 0, 500)
            );
        }
        return $reply;
    }
}
