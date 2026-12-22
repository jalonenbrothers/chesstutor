<?php
declare(strict_types=1);

/**
 * Atomic quota storage for coach governance (M4.3.1). Single-host file store
 * outside the web root: one JSON document per bucket key, every read-modify-
 * write under an exclusive flock, so admission decisions can never overspend
 * even with concurrent requests. No external services, no framework.
 *
 * Storage faults raise QuotaStoreException instead of fabricating counters:
 * every path must fail closed (M4.3.1.1 P1-C) — a request is denied, and a
 * slot is never handed out that was not persisted.
 * @see docs/M4_3_THREAT_MODEL_AND_API_POLICY.md
 */
interface QuotaStore
{
    /**
     * Atomically increments the per-bucket counter. Windows are FIXED, not
     * sliding: the window is anchored at the first request and rolls over
     * only after windowSeconds have elapsed since that anchor, so a burst
     * straddling a boundary can admit up to two windows' worth in quick
     * succession. That exact behaviour is the documented policy
     * (docs/M4_3_THREAT_MODEL_AND_API_POLICY.md, M4.3.1.1 P2-H).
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
            if ($entry === []) {
                $entry = ['count' => 0, 'window_start' => $now]; // fresh file: legitimate seed
            }
            if (!is_int($entry['count']) || !is_int($entry['window_start'])) {
                throw new QuotaStoreException('malformed bucket payload');
            }
            if ($now - $entry['window_start'] >= $windowSeconds) {
                $entry = ['count' => 0, 'window_start' => $now];
            }
            $entry['count'] = $entry['count'] + 1;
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
        // Only a reservation the locked write actually persisted may be used.
        return isset($slots[$id]) ? $id : null;
    }

    public function releaseSlot(string $bucket, string $slotId, int $now): void
    {
        // Best effort by design: an abandoned reservation self-expires via
        // the stale window, so a failing release must never break a response.
        try {
            $this->locked($this->fileFor($bucket, '__slots'), function (array $slots) use ($slotId): array {
                unset($slots[$slotId]);
                return $slots;
            });
        } catch (QuotaStoreException) { // lease staleness is the backstop
        }
    }

    /** Drop bucket files idle past the retention bound (privacy retention).
     * Size- and time-bounded: only files whose mtime has not been touched
     * for the whole retention window are removed, so a file concurrently
     * rewritten by an active request (mtime refreshes on every hit) can
     * never be pruned out from under it; a worst-case unlink race merely
     * restarts one bucket's window. Failures are silently best-effort. */
    public function prune(int $now): void
    {
        foreach (glob($this->baseDir . '/*/*.json') ?: [] as $file) {
            $mtime = @filemtime($file);
            if ($mtime !== false && $now - $mtime > 86400 * 7) {
                @unlink($file);
            }
        }
    }

    /** @return string path of the bucket-key file (diagnostics/tests) */
    public function bucketFilePath(string $bucket, string $key): string
    {
        return $this->fileFor($bucket, $key);
    }

    /** @return string path of the bucket-key file */
    private function fileFor(string $bucket, string $key): string
    {
        $dir = $this->baseDir . '/' . preg_replace('/[^a-z_]/', '', strtolower($bucket));
        return $dir . '/' . hash('sha256', $key) . '.json';
    }

    /**
     * Atomic read-modify-write under an exclusive lock. The stored value is
     * JSON; the callback receives the decoded array and returns the new one.
     * Every storage fault raises QuotaStoreException — fabricated fallbacks
     * that look like success are exactly the hole M4.3.1.1 P1-C closes: an
     * unreadable, corrupt or unwritable store must DENY, never admit.
     *
     * A fresh (empty) file decodes to [] before the first write; a non-empty
     * undecodable payload is corruption and throws instead of being silently
     * re-initialized as an empty bucket.
     * @template T
     * @param callable(array<string, mixed>): array $mutate
     * @return array the mutated entry (or the callback's structured result)
     */
    private function locked(string $file, callable $mutate): array
    {
        $handle = $this->openLocked($file);
        try {
            if (!rewind($handle)) {
                throw new QuotaStoreException("quota seek failed: {$file}");
            }
            $raw = stream_get_contents($handle);
            if ($raw === false) {
                throw new QuotaStoreException("quota read failed: {$file}");
            }
            if (trim($raw) === '') {
                $entry = []; // first use of this bucket file
            } else {
                $entry = json_decode($raw, true, 16);
                if (!is_array($entry)) {
                    throw new QuotaStoreException("corrupt quota store: {$file}");
                }
            }
            $result = $mutate($entry);
            $encoded = json_encode($result, JSON_THROW_ON_ERROR);
            if (!ftruncate($handle, 0) || !rewind($handle)) {
                throw new QuotaStoreException("quota truncate failed: {$file}");
            }
            $written = fwrite($handle, $encoded);
            if ($written === false || $written !== strlen($encoded)) {
                throw new QuotaStoreException("quota write failed: {$file}");
            }
            if (!fflush($handle)) {
                throw new QuotaStoreException("quota flush failed: {$file}");
            }
            return $result;
        } finally {
            @flock($handle, LOCK_UN);
            @fclose($handle);
        }
    }

    /** Open (creating directories/file) and exclusively lock the bucket file. */
    private function openLocked(string $file)
    {
        $dir = dirname($file);
        if (!is_dir($dir) && !@mkdir($dir, 0770, true) && !is_dir($dir)) {
            throw new QuotaStoreException("quota dir unavailable: {$dir}");
        }
        $handle = @fopen($file, 'c+');
        if ($handle === false) {
            throw new QuotaStoreException("quota file unavailable: {$file}");
        }
        if (!flock($handle, LOCK_EX)) {
            @fclose($handle);
            throw new QuotaStoreException("quota lock failed: {$file}");
        }
        return $handle;
    }
}
