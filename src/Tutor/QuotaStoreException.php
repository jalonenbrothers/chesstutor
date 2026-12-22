<?php
declare(strict_types=1);

/**
 * Typed failure raised when the quota/budget storage cannot be read or
 * written safely (unavailable directory, lock failure, corrupt JSON,
 * partial/truncated write). Callers turn this into fail-closed denial:
 * a request must never be admitted on fabricated counters (M4.3.1.1 P1-C).
 */
final class QuotaStoreException extends RuntimeException
{
}
