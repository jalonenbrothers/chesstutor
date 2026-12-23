<?php
declare(strict_types=1);

/**
 * Origin/CSRF policy and anonymous session identity for the coach API
 * (M4.3.1, corrected in M4.3.1.1). Sessions carry no identity claim — only a
 * quota handle: an opaque server-issued id with an HMAC signature and expiry
 * (P1-B). A client can never mint its own quota identity: every missing,
 * malformed, forged or expired token is reissued by the server.
 *
 * HTTPS deployments behind a reverse proxy (Traefik terminates TLS, Apache
 * answers HTTP) declare their public origin through CHESSTUTOR_PUBLIC_ORIGIN;
 * the PHP-observed scheme is never guessed to match the browser's (P0-A).
 * @see docs/M4_3_THREAT_MODEL_AND_API_POLICY.md
 */
final class CoachAccessPolicy
{
    public const SESSION_COOKIE = 'ctcoach';
    private const SESSION_TTL_SECONDS = 86400;

    /* ------------------------------ origin ------------------------------ */

    /**
     * Same-origin enforcement for browser requests: an explicit Origin must
     * match a trusted origin exactly (Origin wins; Referer is the fallback).
     * Clients with neither header are authorized non-browser traffic only
     * under a usable origin policy (P2-F): a malformed configured origin means
     * nothing is trusted, so even headerless clients are denied; with no
     * configured origin the observed Host must at least establish one.
     */
    public static function originAllowed(array $server): bool
    {
        $origin = (string)($server['HTTP_ORIGIN'] ?? '');
        $candidate = $origin !== '' ? $origin : (string)($server['HTTP_REFERER'] ?? '');
        if ($candidate === '') {
            return self::trustedOrigins($server) !== []; // no usable policy: fail closed
        }
        foreach (self::trustedOrigins($server) as $expected) {
            if (self::candidateMatches($candidate, $expected)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Origins a browser may legitimately present.
     * @return array<int, array{scheme: string, host: string, port?: int}>
     */
    public static function trustedOrigins(array $server): array
    {
        $configured = trim((string)(getenv('CHESSTUTOR_PUBLIC_ORIGIN') ?: ''));
        if ($configured !== '') {
            $parsed = parse_url($configured);
            if (!is_array($parsed)
                || !isset($parsed['scheme'], $parsed['host'])
                || !in_array($parsed['scheme'], ['http', 'https'], true)
                || preg_match('/\A[0-9A-Za-z.\-]+\z/', (string)$parsed['host']) !== 1
                || isset($parsed['user'], $parsed['pass'])) {
                return []; // malformed configuration: nothing is trusted, fail closed
            }
            $public = ['scheme' => (string)$parsed['scheme'], 'host' => (string)$parsed['host']];
            if (isset($parsed['port'])) {
                $public['port'] = (int)$parsed['port'];
            }
            $origins = [$public];
            // Direct loopback access from the same machine stays usable for
            // local development even with a configured public origin: the
            // loopback route is not reachable from other hosts.
            if (self::isLoopback((string)($server['REMOTE_ADDR'] ?? ''))) {
                $observed = self::observedOrigin($server);
                if ($observed !== null) {
                    $origins[] = $observed;
                }
            }
            return $origins;
        }
        // No configured origin (local dev servers): trust exactly what this
        // request's own Host header and transport show.
        $observed = self::observedOrigin($server);
        return $observed === null ? [] : [$observed];
    }

    /**
     * Whether the anonymous session cookie may carry the Secure attribute.
     * Behind an HTTPS public front door the answer is always Secure, even
     * though the backend connection is plain HTTP.
     */
    public static function cookieSecure(array $server): bool
    {
        $configured = trim((string)(getenv('CHESSTUTOR_PUBLIC_ORIGIN') ?: ''));
        if ($configured !== '') {
            return str_starts_with($configured, 'https://');
        }
        return !empty($server['HTTPS']) && $server['HTTPS'] !== 'off';
    }

    /* --------------------------- client address -------------------------- */

    /**
     * Canonical client IP for cohort quotas. Arbitrary forwarded headers are
     * never trusted: X-Forwarded-For is honoured only when the connection
     * itself arrives from an explicitly trusted proxy network, taking the
     * rightmost untrusted (client-side) address. Without a trusted-proxy
     * list everyone behind the proxy intentionally shares one proxy-wide
     * cohort — the safe direction (false 429s, never bypasses).
     */
    public static function clientAddress(array $server, array $trustedProxies): string
    {
        $remote = (string)($server['REMOTE_ADDR'] ?? '');
        if ($trustedProxies === [] || $remote === ''
            || !self::addressInNetworks($remote, $trustedProxies)) {
            return $remote; // direct client, or no proxy trust configured
        }
        $forwarded = (string)($server['HTTP_X_FORWARDED_FOR'] ?? '');
        if ($forwarded === '') {
            return $remote; // proxy-wide cohort
        }
        $hops = array_map('trim', explode(',', $forwarded));
        for ($i = count($hops) - 1; $i >= 0; $i -= 1) {
            $hop = $hops[$i];
            if ($hop === '' || filter_var($hop, FILTER_VALIDATE_IP) === false) {
                continue; // never trust malformed hops
            }
            if (self::addressInNetworks($hop, $trustedProxies)) {
                continue; // a chained trusted proxy, keep walking left
            }
            return $hop;
        }
        return $remote; // only trusted proxies in the chain: proxy-wide cohort
    }

    /* --------------------------- session identity ------------------------ */

    /**
     * Stable high-entropy secret for session tokens. Priority: the dedicated
     * CHESSTUTOR_SESSION_SECRET, then a generated key file inside the
     * writable governance directory. The file is created under an exclusive
     * lock (P2-E): parallel cold starts race on one winner — every worker
     * re-reads what the lock holder wrote, so two first requests can never
     * end up signing with different secrets. Returns '' when no secret can
     * be established — callers must then decline to issue sessions.
     */
    public static function sessionSecret(string $dir): string
    {
        $env = trim((string)(getenv('CHESSTUTOR_SESSION_SECRET') ?: ''));
        if ($env !== '') {
            return $env;
        }
        if (!is_dir($dir) && !@mkdir($dir, 0770, true) && !is_dir($dir)) {
            return '';
        }
        $file = rtrim($dir, '/') . '/session-secret';
        $handle = @fopen($file, 'c+'); // create-if-missing, never truncate a winner
        if ($handle === false) {
            return '';
        }
        if (!flock($handle, LOCK_EX)) {
            @fclose($handle);
            return '';
        }
        try {
            if (rewind($handle)) {
                $stored = (string)stream_get_contents($handle);
                if (preg_match('/\A[0-9a-f]{64}\z/', $stored) === 1) {
                    return $stored; // the concurrent winner's (or the durable) secret
                }
            }
            $generated = bin2hex(random_bytes(32));
            if (!ftruncate($handle, 0) || !rewind($handle)
                || fwrite($handle, $generated) === false || !fflush($handle)) {
                return '';
            }
            @chmod($file, 0640);
            return $generated;
        } finally {
            @flock($handle, LOCK_UN);
            @fclose($handle);
        }
    }

    /** Opaque 32-byte session id, hex encoded. Carries no identity. */
    public static function issueSessionId(): string
    {
        return bin2hex(random_bytes(32));
    }

    /** @return string signed cookie token "id.expires.signature" */
    public static function issueSessionToken(string $secret, int $now): ?string
    {
        if ($secret === '') {
            return null;
        }
        $id = self::issueSessionId();
        $expires = $now + self::SESSION_TTL_SECONDS;
        return $id . '.' . $expires . '.' . self::sign($secret, $id, $expires);
    }

    /**
     * Verify a presented cookie token. Returns the session id when it was
     * genuinely issued by this server and has not expired; null otherwise
     * (missing, malformed, forged signature, expired — all reissued).
     */
    public static function verifySessionToken(string $secret, string $token, int $now): ?string
    {
        if ($secret === '' || substr_count($token, '.') !== 2) {
            return null;
        }
        [$id, $expires, $signature] = explode('.', $token);
        if (preg_match('/\A[0-9a-f]{64}\z/', $id) !== 1
            || preg_match('/\A[0-9]{1,12}\z/', $expires) !== 1
            || preg_match('/\A[0-9a-f]{64}\z/', $signature) !== 1) {
            return null;
        }
        if ((int)$expires <= $now) {
            return null; // expired: rotate, never extend a stale token
        }
        if (!hash_equals(self::sign($secret, $id, (int)$expires), $signature)) {
            return null;
        }
        return $id;
    }

    /** Salted hash stored server-side instead of the raw id. */
    public static function sessionHash(string $secret, string $id): string
    {
        return hash('sha256', $secret . '|' . $id);
    }

    /** Set-Cookie header value for the session token. */
    public static function cookieHeader(string $token, bool $secure): string
    {
        return self::SESSION_COOKIE . '=' . $token
            . '; Path=/; Max-Age=' . self::SESSION_TTL_SECONDS
            . '; HttpOnly; SameSite=Lax'
            . ($secure ? '; Secure' : '');
    }

    /* ------------------------------ helpers ------------------------------ */

    /** @param array{scheme: string, host: string, port?: int} $expected */
    private static function candidateMatches(string $candidate, array $expected): bool
    {
        $parsed = parse_url($candidate);
        if (!is_array($parsed) || !isset($parsed['scheme'], $parsed['host'])) {
            return false;
        }
        if ($parsed['scheme'] !== $expected['scheme']
            || strcasecmp((string)$parsed['host'], $expected['host']) !== 0) {
            return false;
        }
        // Browsers omit default ports; explicit ports must match exactly.
        return ($parsed['port'] ?? null) === ($expected['port'] ?? null);
    }

    /** @return array{scheme: string, host: string, port?: int}|null */
    private static function observedOrigin(array $server): ?array
    {
        $host = trim((string)($server['HTTP_HOST'] ?? ''));
        if ($host === '') {
            return null; // no host to protect: fail closed
        }
        $scheme = empty($server['HTTPS']) || $server['HTTPS'] === 'off' ? 'http' : 'https';
        $parsed = parse_url($scheme . '://' . $host);
        if (!is_array($parsed) || !isset($parsed['scheme'], $parsed['host'])) {
            return null;
        }
        $origin = ['scheme' => (string)$parsed['scheme'], 'host' => (string)$parsed['host']];
        if (isset($parsed['port'])) {
            $origin['port'] = (int)$parsed['port'];
        }
        return $origin;
    }

    private static function isLoopback(string $ip): bool
    {
        return $ip === '::1' || str_starts_with($ip, '127.');
    }

    /** Exact addresses or IPv4 CIDR networks (a.b.c.d/nn). */
    private static function addressInNetworks(string $ip, array $networks): bool
    {
        foreach ($networks as $network) {
            $network = trim((string)$network);
            if ($network === '') {
                continue;
            }
            if (!str_contains($network, '/')) {
                if (strcasecmp($network, $ip) === 0) {
                    return true;
                }
                continue;
            }
            [$base, $bits] = explode('/', $network, 2);
            $bits = (int)$bits;
            if ($bits < 0 || $bits > 32 || filter_var($base, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) === false) {
                continue; // malformed entry: never trusted
            }
            $ipLong = ip2long($ip);
            $baseLong = ip2long($base);
            if ($ipLong === false || $baseLong === false) {
                continue;
            }
            $mask = $bits === 0 ? 0 : ((-1 << (32 - $bits)) & 0xFFFFFFFF);
            if (($ipLong & $mask) === ($baseLong & $mask)) {
                return true;
            }
        }
        return false;
    }

    private static function sign(string $secret, string $id, int $expires): string
    {
        return hash_hmac('sha256', $id . '.' . $expires, $secret);
    }
}
