<?php
declare(strict_types=1);

/**
 * Server-trusted spending limits for the coach endpoint (M4.3.2, corrected
 * in M4.3.2.1). Everything is decided here — the browser never influences
 * model, endpoint, price, budget, token count or timeout. All values come
 * from a single trusted server configuration (environment); invalid
 * overrides fail closed: fromEnv() returns null and the endpoint must deny
 * every provider call rather than guess a fallback policy.
 */
final class BudgetConfig
{
    /**
     * Provider-side upper bound: structured output plus reasoning, because
     * router routes may ignore reasoning.max_tokens and think against the
     * whole output budget. Pinned to OpenRouterProvider's caps by test, so
     * raising the provider limits without raising this constant fails the
     * suite instead of silently invaliding every reservation.
     */
    public const PROVIDER_OUTPUT_CEILING_TOKENS = 3072;
    /**
     * Fixed framing overhead for the system prompt, the echoed strict reply
     * schema and request wrapper. The per-byte prompt estimate in
     * minimumWorstCaseTokens() is >= 3x conservative for the JSON bodies
     * actually accepted (bounding every fact, move and question string), so
     * this slack is covered several times over.
     */
    public const PROMPT_FRAMING_SLACK_TOKENS = 1024;
    /** Coach.php's MAX_BODY_BYTES request-input bound. */
    public const MAX_REQUEST_BODY_BYTES = 8192;
    public const DEFAULT_WORST_CASE_TOKENS =
        self::MAX_REQUEST_BODY_BYTES + self::PROMPT_FRAMING_SLACK_TOKENS + self::PROVIDER_OUTPUT_CEILING_TOKENS;

    public function __construct(
        public readonly int $globalDailyRequests,
        public readonly int $globalDailyTokens,
        public readonly int $worstCaseTokensPerRequest
    ) {
    }

    /**
     * Tested conservative upper bound a single request can cost: the raw
     * request body capped at $maxRequestBodyBytes (scored at a pessimistic
     * one token per byte — real JSON runs at least 3-4 bytes per token),
     * plus fixed prompt framing, plus the provider's own output/reasoning
     * caps. A reservation at this level can never be below the real worst
     * case of the request it pays for.
     */
    public static function minimumWorstCaseTokens(int $maxRequestBodyBytes): int
    {
        $bytes = max(0, $maxRequestBodyBytes);
        return $bytes + self::PROMPT_FRAMING_SLACK_TOKENS + self::PROVIDER_OUTPUT_CEILING_TOKENS;
    }

    /**
     * Parse and validate the budget environment. Null means "invalid
     * configuration" and must deny, never default. The request input cap
     * comes from the endpoint's enforced body limit (never client input).
     */
    public static function fromEnv(int $maxRequestBodyBytes = self::MAX_REQUEST_BODY_BYTES): ?self
    {
        $requests = self::positiveInt('COACH_GLOBAL_DAILY_REQUESTS', 250);
        $tokens = self::positiveInt('COACH_GLOBAL_DAILY_TOKENS', 200000);
        $worstCase = self::positiveInt('COACH_WORST_CASE_TOKENS', self::DEFAULT_WORST_CASE_TOKENS);
        if ($requests === null || $tokens === null || $worstCase === null) {
            return null;
        }
        // M4.3.2.1 P1-B: a configured worst case below the tested ceiling is
        // not a budget policy, it is an under-reservation — fail closed.
        if ($worstCase < self::minimumWorstCaseTokens($maxRequestBodyBytes)) {
            error_log('[chess-tutor] COACH_WORST_CASE_TOKENS is below the tested request+output ceiling; budget configuration fails closed');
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
