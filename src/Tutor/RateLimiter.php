<?php
declare(strict_types=1);

require_once __DIR__ . '/QuotaStoreException.php';

/**
 * Admission control for the coach API (M4.3.1): per-session fixed-window
 * quotas (minute and day), per-IP-cohort quotas and a global provider
 * concurrency cap, all decided atomically through a QuotaStore and failing
 * closed. Client-side throttling is UX only; this decision is authoritative.
 * Windows are fixed, not sliding (documented in docs/M4_3_THREAT_MODEL_AND_API_POLICY.md).
 *
 * Storage faults are typed denials (M4.3.1.1 P1-C): reason 'storage' must
 * reach the endpoint as a hard failure with zero provider calls. The
 * in-flight lease (M4.3.1.1 P1-D) is derived from the maximum effective
 * provider deadline plus a margin, so two long provider calls cannot have
 * their reservations expire while they are still running.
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
    /** Fallback lease when no provider deadline is configured. */
    public const DEFAULT_SLOT_LEASE_SECONDS = 130;

    public function __construct(
        private readonly QuotaStore $store,
        private readonly array $limits,
        private readonly ?int $now = null,
        private readonly int $slotLeaseSeconds = self::DEFAULT_SLOT_LEASE_SECONDS
    ) {
    }

    /**
     * Count one request against every admission bucket.
     * @return array{ok: bool, retry_after?: int, reason?: string, storage?: bool}
     */
    public function admit(string $sessionHash, string $ipHash, ?int $now = null): array
    {
        $now ??= $this->now ?? time();
        try {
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
        } catch (QuotaStoreException $error) {
            // Fail closed with a typed reason: no admission on a broken store.
            error_log('[chess-tutor] quota store failure: ' . $error->getMessage());
            return ['ok' => false, 'retry_after' => 60, 'reason' => 'storage', 'storage' => true];
        }
        return ['ok' => true];
    }

    /**
     * Reserve a global provider concurrency slot, or null when saturated.
     * Storage faults propagate as QuotaStoreException: a slot may never be
     * granted against a store that could not persist it.
     * The lease bounds crashed reservations (deadline + margin).
     */
    public function reserveProviderSlot(?int $now = null): ?string
    {
        $now ??= $this->now ?? time();
        return $this->store->acquireSlot(
            'inflight',
            (int)($this->limits['inflight'] ?? self::DEFAULTS['inflight']),
            $now,
            $this->slotLeaseSeconds
        );
    }

    /** Release a reserved slot; best effort — the lease is the backstop. */
    public function releaseProviderSlot(string $slot, ?int $now = null): void
    {
        try {
            $this->store->releaseSlot('inflight', $slot, $now ?? $this->now ?? time());
        } catch (QuotaStoreException) { // lease staleness covers it
        }
    }
}
