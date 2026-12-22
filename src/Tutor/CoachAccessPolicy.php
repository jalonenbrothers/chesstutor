<?php
declare(strict_types=1);

/**
 * Origin/CSRF policy and anonymous session identity for the coach API
 * (M4.3.1). Sessions carry no identity claim — only a quota handle: an
 * opaque id issued by the server, stored server-side as a salted hash.
 * @see docs/M4_3_THREAT_MODEL_AND_API_POLICY.md
 */
final class CoachAccessPolicy
{
    public const SESSION_COOKIE = 'ctcoach';

    /**
     * Same-origin enforcement for browser requests: an explicit Origin must
     * match exactly; without Origin a Referer must match; with neither header
     * the client is non-browser (still fully quota-bound and unable to
     * implicate a victim's cookie implicitly).
     */
    public static function originAllowed(array $server): bool
    {
        $scheme = (empty($server['HTTPS']) ? 'http' : 'https');
        $host = (string)($server['HTTP_HOST'] ?? '');
        if ($host === '') {
            return false; // no host to protect: fail closed
        }
        $origin = (string)($server['HTTP_ORIGIN'] ?? '');
        if ($origin !== '') {
            return self::sameHost($origin, $scheme, $host);
        }
        $referer = (string)($server['HTTP_REFERER'] ?? '');
        if ($referer !== '') {
            return self::sameHost($referer, $scheme, $host);
        }
        return true;
    }

    /** Opaque 32-byte session id, hex encoded. Carries no identity. */
    public static function issueSessionId(): string
    {
        return bin2hex(random_bytes(32));
    }

    /** Salted hash stored server-side instead of the raw id. */
    public static function sessionHash(string $id): string
    {
        $salt = (string)getenv('CHESSTUTOR_SESSION_SALT');
        if ($salt === '') {
            // Deterministic per-installation salt keeps store files useless
            // elsewhere without adding a mandatory configuration step.
            $salt = dirname(__DIR__, 2) . '/config/config.php';
        }
        return hash('sha256', $salt . '|' . $id);
    }

    /** Set-Cookie header value for the session id. */
    public static function cookieHeader(string $id, bool $secure): string
    {
        return self::SESSION_COOKIE . '=' . $id
            . '; Path=/; Max-Age=86400; HttpOnly; SameSite=Lax'
            . ($secure ? '; Secure' : '');
    }

    /** Scheme+host+port comparison against the expected values (the expected
     * host may itself carry an explicit port, e.g. local dev servers). */
    private static function sameHost(string $candidate, string $scheme, string $host): bool
    {
        $parsed = parse_url($candidate);
        $expected = parse_url($scheme . '://' . $host);
        if (!is_array($parsed) || !is_array($expected)
            || !isset($parsed['scheme'], $parsed['host'], $expected['host'])) {
            return false;
        }
        if ($parsed['scheme'] !== $scheme
            || strcasecmp((string)$parsed['host'], (string)$expected['host']) !== 0) {
            return false;
        }
        // Browsers omit default ports on both sides; explicit ports must match.
        return ($parsed['port'] ?? null) === ($expected['port'] ?? null);
    }
}
