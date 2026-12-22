<?php
declare(strict_types=1);

require_once __DIR__ . '/TutorProviderResult.php';

/**
 * Boundary interface for the AI coach provider. Tests inject a fake; the real
 * implementation talks to OpenRouter through an injectable HTTP transport.
 * The provider returns raw decoded reply data — never HTML, never free-form
 * strings that could reach the DOM unvalidated — plus the usage metadata
 * the endpoint needs to settle budget reservations (M4.3.2).
 */
interface TutorProvider
{
    /**
     * Ask the model to answer for the given validated context and return the
     * raw decoded reply together with validated provider usage, finish
     * reason, model id and latency.
     *
     * @param array<int, array{role: string, content: string}> $messages
     * @param array<string, mixed> $replySchema strict JSON schema for the answer
     */
    public function completeResult(array $messages, array $replySchema): TutorProviderResult;
}
