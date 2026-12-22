<?php
declare(strict_types=1);

/**
 * Atomic quota storage for coach governance (M4.3.1). Single-host file store
 * outside the web root: one JSON document per bucket key, every read-modify-
 * write under an exclusive flock, so admission decisions can never overspend
 * even with concurrent requests. No external services, no framework.
 * @see docs/M4_3_THREAT_MODEL_AND_API_POLICY.md
 */
interface QuotaStore
{
    /**
     * Atomically increment the rolling-window counter for a bucket key.
     * @return array{count: int, window_start: int}
     */
    public function increment(string $bucket, string $key, int $windowSeconds, int $now): array;

    /**
     * Reserve one concurrency slot, or null when the limit is reached.
     * Stale reservations (older than $staleSeconds) self-expire first.
     * @return string|null slot id
     */
    public function acquireSlot(string $bucket, int $limit, int $now, int $staleSeconds): ?string;

    /** Release a previously acquired slot. Unknown slots are a no-op. */
    public function releaseSlot(string $bucket, string $slotId, int $now): void;

    /** Drop expired bucket/record files (privacy-friendly retention). */
    public function prune(int $now): void;
}

final class FileQuotaStore implements QuotaStore
{
    public function __construct(private readonly string $baseDir)
    {
    }

    /** @return array{count: int, window_start: int} */
    public function increment(string $bucket, string $key, int $windowSeconds, int $now): array
    {
        return $this->locked($this->fileFor($bucket, $key), function (array $entry) use ($windowSeconds, $now): array {
            if ($now - (int)($entry['window_start'] ?? 0) >= $windowSeconds) {
                $entry = ['count' => 0, 'window_start' => $now];
            }
            $entry['count'] = (int)($entry['count'] ?? 0) + 1;
            return $entry;
        });
    }

    public function acquireSlot(string $bucket, int $limit, int $now, int $staleSeconds): ?string
    {
        $id = bin2hex(random_bytes(8));
        $slots = $this->locked($this->fileFor($bucket, '__slots'), function (array $slots) use ($limit, $now, $staleSeconds, $id): array {
            // Crash safety: reservations older than the stale window die.
            $slots = array_filter($slots, fn($at) => is_int($at) && $now - $at < $staleSeconds);
            if (count($slots) < $limit) {
                $slots[$id] = $now;
            }
            return $slots;
        });
        return isset($slots[$id]) ? $id : null;
    }

    public function releaseSlot(string $bucket, string $slotId, int $now): void
    {
        $this->locked($this->fileFor($bucket, '__slots'), function (array $slots) use ($slotId): array {
            unset($slots[$slotId]);
            return $slots;
        });
    }

    public function prune(int $now): void
    {
        // Quota files are tiny and short-lived; pruning removes whole bucket
        // directories' expired entries opportunistically on issue paths.
        foreach (glob($this->baseDir . '/*/*.json') ?: [] as $file) {
            $raw = json_decode((string)file_get_contents($file), true);
            if (is_array($raw) && isset($raw['window_start']) && $now - (int)$raw['window_start'] > 86400 * 8) {
                @unlink($file);
            }
        }
    }

    /** @return string path of the bucket-key file */
    private function fileFor(string $bucket, string $key): string
    {
        $dir = $this->baseDir . '/' . preg_replace('/[^a-z_]/', '', strtolower($bucket));
        if (!is_dir($dir)) {
            @mkdir($dir, 0770, true);
        }
        return $dir . '/' . hash('sha256', $key) . '.json';
    }

    /**
     * Atomic read-modify-write under an exclusive lock. The stored value is
     * JSON; the callback receives the decoded array and returns the new one.
     * @template T
     * @param callable(array<string, mixed>): array $mutate
     * @return array the mutated entry (or the callback's structured result)
     */
    private function locked(string $file, callable $mutate): array
    {
        $handle = fopen($file, 'c+');
        if ($handle === false) {
            return ['count' => 1, 'window_start' => PHP_INT_MAX]; // fail closed: no store, no admission
        }
        try {
            flock($handle, LOCK_EX);
            $raw = stream_get_contents($handle) ?: '';
            $entry = json_decode($raw, true);
            if (!is_array($entry)) {
                $entry = [];
            }
            $result = $mutate($entry);
            ftruncate($handle, 0);
            rewind($handle);
            fwrite($handle, json_encode($result, JSON_THROW_ON_ERROR));
            return $result;
        } finally {
            flock($handle, LOCK_UN);
            fclose($handle);
        }
    }
}
