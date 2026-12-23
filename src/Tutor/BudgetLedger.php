<?php
declare(strict_types=1);

require_once __DIR__ . '/QuotaStoreException.php';

/**
 * Atomic worst-case budget reservations for provider spending (M4.3.2).
 *
 * A model call may only happen after its conservative worst-case units have
 * been reserved against a fixed-window daily budget: reserve() atomically
 * checks spent + active reservations + the new amount against the cap and
 * only persists successful reservations. Settlement then charges the actual
 * usage when it is known and plausible, and the reserved worst case
 * otherwise (unknown usage, timeout, crash) — a spend is never silently
 * refunded. Releases before the call charge nothing.
 *
 * Crash accounting (documented policy): a reservation whose holder dies is
 * charged in full when its lease expires, at the next reserve() touching
 * the same scope — so a worst-case budget can never be exceeded even in
 * storage-of-death bursts. Single-host atomicity rides the same exclusive
 * flock machinery as the quota store.
 * @see docs/M4_3_THREAT_MODEL_AND_API_POLICY.md
 */
interface BudgetLedger
{
    /**
     * Reserve $amount units atomically against a $cap fixed-window budget.
     * The $ttlSeconds lease bounds a crashed reservation's hold.
     * @return array{id: ?string, reason: ?string, retry_after: ?int}
     *         id is null on denial: reason 'budget' with a window-bounded
     *         retry_after, or reason 'storage' when the ledger failed.
     */
    public function reserve(string $scope, string $key, int $amount, int $cap, int $now, int $ttlSeconds): array;

    /**
     * End a reservation and charge it: the actual amount when known and
     * within the reserve; the reserved worst case when usage is unknown,
     * malformed or negative (conservative retention — timeouts and unknown
     * usage never refund a possibly-billable attempt). An actual amount
     * ABOVE the reserve is a budget-overrun incident: the real total is
     * recorded, the scope is halted (reserve() denies until the daily
     * window rolls) and the server log carries the alarm — never a silent
     * normal settlement (M4.3.2.1 P1-B).
     */
    public function settle(string $scope, string $key, string $id, ?int $actualAmount, int $amount, int $now): void;

    /**
     * End a reservation without charging (pre-flight failure). Best effort:
     * when the release cannot be persisted the reservation stays recorded
     * and is charged in full at its lease expiry by the documented crash
     * policy — the conservative side, never an unbooking-by-ignorance.
     */
    public function release(string $scope, string $key, string $id, int $now): void;
}

final class FileBudgetLedger implements BudgetLedger
{
    private const WINDOW_SECONDS = 86400;

    public function __construct(private readonly string $baseDir)
    {
    }

    public function reserve(string $scope, string $key, int $amount, int $cap, int $now, int $ttlSeconds): array
    {
        if ($amount < 1 || $cap < 1) {
            return ['id' => null, 'reason' => 'storage', 'retry_after' => null]; // misconfiguration denies
        }
        $id = bin2hex(random_bytes(8));
        $overrun = false;
        try {
            $entry = $this->locked($this->fileFor('budget_' . $scope, $key), function (array $entry) use ($amount, $cap, $now, $ttlSeconds, $id, &$overrun): array {
                $entry = $this->expireReservations($entry, $now);
                if ($now - $entry['window_start'] >= self::WINDOW_SECONDS) {
                    $entry = ['spent' => 0, 'window_start' => $now, 'reservations' => []];
                }
                if (!empty($entry['overrun'])) {
                    // Emergency cutoff (M4.3.2.1 P1-B): an earlier call spent
                    // above its reserve on this scope; halt admissions until
                    // the daily window rolls. Record nothing, admit nothing.
                    $overrun = true;
                    return $entry;
                }
                $inflight = 0;
                foreach ($entry['reservations'] as $reservation) {
                    $inflight += $reservation['amount'];
                }
                if ($entry['spent'] + $inflight + $amount <= $cap) {
                    $entry['reservations'][$id] = ['amount' => $amount, 'expires' => $now + $ttlSeconds];
                }
                return $entry;
            });
        } catch (QuotaStoreException $error) {
            error_log('[chess-tutor] budget ledger failure: ' . $error->getMessage());
            return ['id' => null, 'reason' => 'storage', 'retry_after' => null];
        }
        if ($overrun) {
            return [
                'id' => null,
                'reason' => 'overrun',
                'retry_after' => max(1, self::WINDOW_SECONDS - ($now - $entry['window_start']))
            ];
        }
        if (isset($entry['reservations'][$id])) {
            return ['id' => $id, 'reason' => null, 'retry_after' => null];
        }
        return [
            'id' => null,
            'reason' => 'budget',
            'retry_after' => max(1, self::WINDOW_SECONDS - ($now - $entry['window_start']))
        ];
    }

    public function settle(string $scope, string $key, string $id, ?int $actualAmount, int $amount, int $now): void
    {
        try {
            $this->locked($this->fileFor('budget_' . $scope, $key), function (array $entry) use ($id, $actualAmount, $amount): array {
                if (isset($entry['reservations'][$id])) {
                    if ($actualAmount !== null && $actualAmount < 0) {
                        $actualAmount = null; // distrust: settle conservatively
                    }
                    if ($actualAmount !== null && $actualAmount > $amount) {
                        // Budget-overrun incident (M4.3.2.1 P1-B): the provider
                        // spent above the reserved worst case. Record at least
                        // the real reported total, halt this scope's admissions
                        // until the window rolls, and raise the alarm. The
                        // under-reserve call is already spent money — the job
                        // left is honest accounting and stopping more.
                        $entry['overrun'] = true;
                        $charge = $actualAmount;
                        error_log("[chess-tutor] budget overrun incident: {$actualAmount} tokens reported against a {$amount}-token reservation; admissions halted until the window rolls");
                    } else {
                        // Known usage within the reserve, or unknown/malformed
                        // usage (null): charge the actual when plausible, else
                        // retain the conservative reservation in full.
                        $charge = ($actualAmount !== null && $actualAmount <= $amount) ? $actualAmount : $amount;
                    }
                    unset($entry['reservations'][$id]);
                    $entry['spent'] += $charge;
                }
                return $entry;
            });
        } catch (QuotaStoreException $error) {
            // The still-recorded reservation expires and is charged in full
            // by the next reserve on that scope — never silently refunded.
            error_log('[chess-tutor] budget settlement deferred to lease expiry: ' . $error->getMessage());
        }
    }

    public function release(string $scope, string $key, string $id, int $now): void
    {
        try {
            $this->locked($this->fileFor('budget_' . $scope, $key), function (array $entry) use ($id): array {
                unset($entry['reservations'][$id]);
                return $entry;
            });
        } catch (QuotaStoreException $error) { // unbookable: stays recorded, expires fully charged
            error_log('[chess-tutor] budget release failed; reservation expires charged in full: ' . $error->getMessage());
        }
    }

    /**
     * Expire and fully charge reservations whose lease has passed: the
     * documented crash policy — a died holder keeps its worst-case hold.
     * @param array<string, mixed> $entry
     * @return array<string, mixed>
     */
    private function expireReservations(array $entry, int $now): array
    {
        foreach ($entry['reservations'] as $id => $reservation) {
            if ($now >= $reservation['expires']) {
                $entry['spent'] += $reservation['amount'];
                unset($entry['reservations'][$id]);
            }
        }
        return $entry;
    }

    /** Structural validation + fresh-file seeding for ledger entries. */
    private function normalize(array $entry, int $now): array
    {
        if ($entry === []) {
            return ['spent' => 0, 'window_start' => $now, 'reservations' => []];
        }
        if (!is_int($entry['spent'] ?? null) || !is_int($entry['window_start'] ?? null)
            || !is_array($entry['reservations'] ?? null)
            || (isset($entry['overrun']) && !is_bool($entry['overrun']))) {
            throw new QuotaStoreException('malformed budget ledger payload');
        }
        foreach ($entry['reservations'] as $reservation) {
            if (!is_array($reservation) || !is_int($reservation['amount'] ?? null)
                || !is_int($reservation['expires'] ?? null)) {
                throw new QuotaStoreException('malformed budget reservation');
            }
        }
        return $entry;
    }

    /* ---------------- shared fail-closed file machinery (QuotaStore) ------ */

    private function fileFor(string $bucket, string $key): string
    {
        $dir = $this->baseDir . '/' . preg_replace('/[^a-z_]/', '', strtolower($bucket));
        return $dir . '/' . hash('sha256', $key) . '.json';
    }

    /**
     * Atomic read-modify-write under an exclusive lock, fully fail-closed
     * (M4.3.1.1 P1-C semantics): open/lock/read/decode/truncate/write/flush
     * faults raise QuotaStoreException; corrupt payloads deny rather than
     * reinitializing as empty.
     * @param callable(array<string, mixed>): array $mutate
     * @return array<string, mixed>
     */
    private function locked(string $file, callable $mutate): array
    {
        $handle = $this->openLocked($file);
        try {
            if (!rewind($handle)) {
                throw new QuotaStoreException("ledger seek failed: {$file}");
            }
            $raw = stream_get_contents($handle);
            if ($raw === false) {
                throw new QuotaStoreException("ledger read failed: {$file}");
            }
            if (trim($raw) === '') {
                $entry = [];
            } else {
                $entry = json_decode($raw, true, 16);
                if (!is_array($entry)) {
                    throw new QuotaStoreException("corrupt ledger store: {$file}");
                }
            }
            $entry = $this->normalize($entry, 0);
            $result = $mutate($entry);
            $result = $this->normalize($result, 0);
            $encoded = json_encode($result, JSON_THROW_ON_ERROR);
            if (!ftruncate($handle, 0) || !rewind($handle)) {
                throw new QuotaStoreException("ledger truncate failed: {$file}");
            }
            $written = fwrite($handle, $encoded);
            if ($written === false || $written !== strlen($encoded)) {
                throw new QuotaStoreException("ledger write failed: {$file}");
            }
            if (!fflush($handle)) {
                throw new QuotaStoreException("ledger flush failed: {$file}");
            }
            return $result;
        } finally {
            @flock($handle, LOCK_UN);
            @fclose($handle);
        }
    }

    private function openLocked(string $file)
    {
        $dir = dirname($file);
        if (!is_dir($dir) && !@mkdir($dir, 0770, true) && !is_dir($dir)) {
            throw new QuotaStoreException("ledger dir unavailable: {$dir}");
        }
        $handle = @fopen($file, 'c+');
        if ($handle === false) {
            throw new QuotaStoreException("ledger file unavailable: {$file}");
        }
        if (!flock($handle, LOCK_EX)) {
            @fclose($handle);
            throw new QuotaStoreException("ledger lock failed: {$file}");
        }
        return $handle;
    }
}
