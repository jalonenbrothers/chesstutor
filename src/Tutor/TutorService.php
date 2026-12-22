<?php
declare(strict_types=1);

require_once __DIR__ . '/TutorProvider.php';
require_once __DIR__ . '/TutorProviderResult.php';
require_once __DIR__ . '/TutorProviderException.php';
require_once __DIR__ . '/TutorContextValidator.php';
require_once __DIR__ . '/TutorReplyValidator.php';
require_once __DIR__ . '/TutorPrompt.php';

/**
 * Orchestrates one coaching request: validate the incoming context, ask the
 * provider through an injectable transport boundary, validate the reply
 * against the strict contract, and fall back deterministically to authored
 * local text whenever the provider fails or misbehaves. The service never
 * touches HTML and never lets model output influence the chess state.
 *
 * M4.3.2: coachWithUsage() additionally reports the validated provider
 * usage (null when the provider failed or reported nothing usable) so the
 * endpoint can settle its budget reservation conservatively.
 */
final class TutorService
{
    public function __construct(private readonly TutorProvider $provider)
    {
    }

    /**
     * @param array<string, mixed> $context raw client-reported context
     * @return array{message: string, mode: string, context_id: string, schema_version: int}
     */
    public function coach(array $context): array
    {
        return $this->coachWithUsage($context)['reply'];
    }

    /**
     * @param array<string, mixed> $context raw client-reported context
     * @return array{reply: array{message: string, mode: string, context_id: string, schema_version: int},
     *               usage_tokens: ?int, finish_reason: ?string, model: ?string, latency_ms: ?int}
     */
    public function coachWithUsage(array $context): array
    {
        $validated = TutorContextValidator::validate($context);
        try {
            $result = $this->provider->completeResult(
                TutorPrompt::messages($validated),
                TutorPrompt::replySchema($validated)
            );
            $reply = TutorReplyValidator::validate($result->reply ?? [], $validated);
            $message = TutorPrompt::renderReply($reply, $validated);
            return [
                'reply' => [
                    'message' => $message,
                    // Honest attribution (P3-H): a model reply that rendered
                    // only deterministic authored fallback content is
                    // labelled fallback — model success never masquerades as
                    // a model-derived explanation.
                    'mode' => $message === TutorPrompt::fallbackMessage($validated) ? 'fallback' : 'ai',
                    'context_id' => $validated['context_id'],
                    'schema_version' => TutorPrompt::REPLY_SCHEMA_VERSION
                ],
                // Usage is only set when the provider genuinely reported a
                // usable total; timeouts, malformed output, schema violations
                // and hallucinated ids degrade to fallback with null usage,
                // which settlement charges at the reserved worst case.
                'usage_tokens' => $result->usageTokens,
                'finish_reason' => $result->finishReason,
                'model' => $result->model,
                'latency_ms' => $result->latencyMs
            ];
        } catch (TutorProviderException $e) {
            // Provider timeouts, refusals, malformed output, schema violations
            // and hallucinated ids all degrade to the deterministic fallback.
            // The possibly-billable attempt keeps its worst-case accounting:
            // unknown usage is settled conservatively by the endpoint.
            error_log('[chess-tutor] coach fallback (' . $e->errorCode . '): ' . $e->getMessage());
            return [
                'reply' => [
                    'message' => TutorPrompt::fallbackMessage($validated),
                    'mode' => 'fallback',
                    'context_id' => $validated['context_id'],
                    'schema_version' => TutorPrompt::REPLY_SCHEMA_VERSION
                ],
                'usage_tokens' => null,
                'finish_reason' => null,
                'model' => null,
                'latency_ms' => null
            ];
        }
    }
}
