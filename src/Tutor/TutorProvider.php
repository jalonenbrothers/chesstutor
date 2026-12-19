<?php
declare(strict_types=1);

/**
 * Boundary interface for the AI coach provider. Tests inject a fake; the real
 * implementation talks to OpenRouter through an injectable HTTP transport.
 * The provider returns raw decoded JSON only — never HTML, never free-form
 * strings that could reach the DOM unvalidated.
 */
interface TutorProvider
{
    /**
     * Ask the model to answer for the given validated context and return the
     * raw decoded reply array (its structure is validated afterwards).
     *
     * @param array<int, array{role: string, content: string}> $messages
     * @param array<string, mixed> $replySchema strict JSON schema for the answer
     * @return array<string, mixed>
     */
    public function complete(array $messages, array $replySchema): array;
}
