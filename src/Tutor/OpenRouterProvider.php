<?php
declare(strict_types=1);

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
    private readonly mixed $transport;

    public function __construct(
        private readonly string $key,
        private readonly string $model,
        private readonly int $timeoutSeconds,
        ?callable $transport = null
    ) {
        // Production gets the real cURL transport; tests inject a fake.
        $this->transport = $transport ?? $this->defaultTransport();
    }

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
            'max_tokens' => 320,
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
        if (!is_string($content) || $content === '') {
            throw new TutorProviderException(
                TutorProviderException::CODE_BAD_RESPONSE,
                502,
                'Provider response without message content.'
            );
        }
        try {
            return json_decode($content, true, 16, JSON_THROW_ON_ERROR);
        } catch (JsonException $e) {
            throw new TutorProviderException(
                TutorProviderException::CODE_BAD_RESPONSE,
                502,
                'Structured reply content was not valid JSON: ' . substr($content, 0, 500)
            );
        }
    }
}
