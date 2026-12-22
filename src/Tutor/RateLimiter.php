<?php
declare(strict_types=1);

/**
 * Admission control for the coach API (M4.3.1): per-session fixed-window
 * quotas (minute and day), per-IP-cohort quotas and a global provider
 * concurrency cap, all decided atomically through a QuotaStore and failing
 * closed. Client-side throttling is UX only; this decision is authoritative.
 * Windows are fixed, not sliding (documented in docs/M4_3_THREAT_MODEL_AND_API_POLICY.md).
 * @see docs/M4_3_THREAT_MODEL_AND_API_POLICY.md
 */
final class RateLimiter
{
    public const DEFAULTS = [
        'session_minute' => 6,
        'session_day' => 80,
        'ip_minute' => 30,
        'inflight' => 2
    ];

    public function __construct(
        private readonly QuotaStore $store,
        private readonly array $limits,
        private readonly ?int $now = null
    ) {
    }

    /**
     * Count one request against every admission bucket.
     * @return array{ok: bool, retry_after?: int, reason?: string}
     */
    public function admit(string $sessionHash, string $ipHash, ?int $now = null): array
    {
        $now ??= $this->now ?? time();
        foreach ([
            ['session_minute', $sessionHash, 60],
            ['session_day', $sessionHash, 86400],
            ['ip_minute', $ipHash, 60]
        ] as [$bucket, $key, $window]) {
            $entry = $this->store->increment($bucket, $key, $window, $now);
            if ($entry['count'] > ($this->limits[$bucket] ?? self::DEFAULTS[$bucket])) {
                return [
                    'ok' => false,
                    'retry_after' => max(1, $window - ($now - $entry['window_start'])),
                    'reason' => $bucket
                ];
            }
        }
        return ['ok' => true];
    }

    /** Reserve a global provider concurrency slot, or null when saturated. */
    public function reserveProviderSlot(?int $now = null): ?string
    {
        $now ??= $this->now ?? time();
        return $this->store->acquireSlot(
            'inflight',
            (int)($this->limits['inflight'] ?? self::DEFAULTS['inflight']),
            $now,
            60 // crash safety: an abandoned reservation self-expires
        );
    }

    public function releaseProviderSlot(string $slot, ?int $now = null): void
    {
        $this->store->releaseSlot('inflight', $slot, $now ?? $this->now ?? time());
    }
}
