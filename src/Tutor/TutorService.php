<?php
declare(strict_types=1);

require_once __DIR__ . '/TutorProvider.php';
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
        $validated = TutorContextValidator::validate($context);
        try {
            $raw = $this->provider->complete(
                TutorPrompt::messages($validated),
                TutorPrompt::replySchema($validated)
            );
            $reply = TutorReplyValidator::validate($raw, $validated);
            $message = TutorPrompt::renderReply($reply, $validated);
            return [
                'message' => $message,
                // Honest attribution (P3-H): a model reply that rendered
                // only deterministic authored fallback content is
                // labelled fallback — model success never masquerades as
                // a model-derived explanation.
                'mode' => $message === TutorPrompt::fallbackMessage($validated) ? 'fallback' : 'ai',
                'context_id' => $validated['context_id'],
                'schema_version' => TutorPrompt::REPLY_SCHEMA_VERSION
            ];
        } catch (TutorProviderException $e) {
            // Provider timeouts, refusals, malformed output, schema violations
            // and hallucinated ids all degrade to the deterministic fallback.
            error_log('[chess-tutor] coach fallback (' . $e->errorCode . '): ' . $e->getMessage());
            return [
                'message' => TutorPrompt::fallbackMessage($validated),
                'mode' => 'fallback',
                'context_id' => $validated['context_id'],
                'schema_version' => TutorPrompt::REPLY_SCHEMA_VERSION
            ];
        }
    }
}
