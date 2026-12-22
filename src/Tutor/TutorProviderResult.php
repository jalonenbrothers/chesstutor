<?php
declare(strict_types=1);

require_once __DIR__ . '/QuotaStoreException.php';

/**
 * Provider result carrying everything the caller needs for budget
 * settlement (M4.3.2): the decoded raw reply array, the provider-reported
 * usage (validated, null when missing/untrusted), the finish reason, the
 * model id that actually answered and the observed latency.
 */
final class TutorProviderResult
{
    /**
     * @param array<string, mixed>|null $reply decoded provider reply JSON
     * @param int|null $usageTokens provider-reported total tokens (null when absent, malformed or implausibly large)
     */
    public function __construct(
        public readonly ?array $reply,
        public readonly ?int $usageTokens,
        public readonly ?string $finishReason,
        public readonly ?string $model,
        public readonly ?int $latencyMs
    ) {
    }

    /** Compatibility adapter: plain-reply view of a successful result. */
    public static function fromReply(array $reply): self
    {
        return new self($reply, null, null, null, null);
    }
}
