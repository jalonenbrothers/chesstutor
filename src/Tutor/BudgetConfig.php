<?php
declare(strict_types=1);

/**
 * Server-trusted spending limits for the coach endpoint (M4.3.2).
 * Everything is decided here — the browser never influences model,
 * endpoint, price, budget, token count or timeout. All values come from a
 * single trusted server configuration (environment); invalid overrides
 * fail closed: fromEnv() returns null and the endpoint must deny every
 * provider call rather than guess a fallback policy.
 */
final class BudgetConfig
{
    public function __construct(
        public readonly int $globalDailyRequests,
        public readonly int $globalDailyTokens,
        public readonly int $worstCaseTokensPerRequest
    ) {
    }

    /**
     * Parse and validate the budget environment. Null means "invalid
     * configuration" and must deny, never default.
     */
    public static function fromEnv(): ?self
    {
        $requests = self::positiveInt('COACH_GLOBAL_DAILY_REQUESTS', 250);
        $tokens = self::positiveInt('COACH_GLOBAL_DAILY_TOKENS', 200000);
        $worstCase = self::positiveInt('COACH_WORST_CASE_TOKENS', 6144);
        if ($requests === null || $tokens === null || $worstCase === null) {
            return null;
        }
        // A worst case larger than the daily token budget is a usable (if
        // pessimistic) configuration: the first request simply does not fit
        // and is denied safely — not a validation error.
        return new self($requests, $tokens, $worstCase);
    }

    /** Strictly numeric, >= 1 environment value or a documented default. */
    private static function positiveInt(string $name, int $default): ?int
    {
        $raw = getenv($name);
        if ($raw === false || (string)$raw === '') {
            return $default;
        }
        if (preg_match('/\A[0-9]+\z/', trim((string)$raw)) !== 1) {
            error_log("[chess-tutor] invalid {$name}; budget configuration fails closed");
            return null;
        }
        $value = (int)$raw;
        return $value >= 1 ? $value : null;
    }
}
