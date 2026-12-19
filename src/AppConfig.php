<?php
declare(strict_types=1);

final class AppConfig
{
    private const CONFIG_FILE = __DIR__ . '/../config/config.php';
    private const LEGACY_ENV_FILE = __DIR__ . '/../config/.env';

    private static ?array $values = null;
    private static ?array $legacy = null;

    public static function openrouter(): array
    {
        $disabled = self::aiDisabled();
        return [
            'api_key' => $disabled ? '' : self::pick('OPENROUTER_API_KEY', ['openrouter', 'api_key'], 'OPENROUTER_API_KEY'),
            'model' => $disabled ? '' : self::pick('OPENROUTER_MODEL', ['openrouter', 'model'], 'OPENROUTER_MODEL'),
        ];
    }

    public static function db(): array
    {
        $db = self::path(['db']);
        return [
            'host' => self::pick('MYSQL_HOST', ['db', 'host']) ?: 'chesstutor-db',
            'port' => (int)(self::pick('MYSQL_PORT', ['db', 'port']) ?: (is_array($db) ? ($db['port'] ?? 3306) : 3306)),
            'name' => self::pick('MYSQL_DATABASE', ['db', 'name']) ?: 'chesstutordb',
            'user' => self::pick('MYSQL_USER', ['db', 'user']) ?: 'chesstutor',
            'password' => self::pick('MYSQL_PASSWORD', ['db', 'password']),
        ];
    }

    public static function environment(): string
    {
        return self::pick('APP_ENV', ['app', 'env']) ?: 'production';
    }

    /**
     * Request timeout for the tutor endpoint, in seconds. 0 means "not
     * configured" — the endpoint then falls back to the client default
     * (free-model routers regularly need 10-60+ seconds).
     */
    public static function openrouterTimeout(): int
    {
        $value = (int)self::pick('OPENROUTER_TIMEOUT', ['openrouter', 'timeout']);
        return $value > 0 ? $value : 0;
    }

    private static function pick(string $envVar, array $path, string $legacyKey = ''): string
    {
        // Only a non-empty environment variable overrides the config files:
        // deployments such as docker-compose commonly export empty defaults
        // (OPENROUTER_API_KEY=${OPENROUTER_API_KEY:-}), which must fall
        // through to config/config.php instead of masking its real values.
        $env = getenv($envVar);
        if (is_string($env) && $env !== '') {
            return $env;
        }
        $value = self::path($path);
        if (is_scalar($value) && (string)$value !== '') {
            return (string)$value;
        }
        if ($legacyKey !== '') {
            $legacy = self::legacy();
            $value = $legacy[$legacyKey] ?? '';
            if (is_string($value)) {
                return $value;
            }
        }
        return '';
    }

    /**
     * Explicit AI kill-switch for test servers and offline deployments:
     * OPENROUTER_DISABLED=1 forces the offline setup answer even when
     * config/config.php carries a real, working key. Docker-exported
     * empty/0/false values mean "not disabled", like everywhere else.
     */
    private static function aiDisabled(): bool
    {
        $flag = getenv('OPENROUTER_DISABLED');
        if ($flag === false || $flag === '') {
            return false;
        }
        return !in_array(strtolower($flag), ['0', 'false', 'no', 'off'], true);
    }

    private static function path(array $path): mixed
    {
        $scope = self::all();
        foreach ($path as $part) {
            if (!is_array($scope) || !array_key_exists($part, $scope)) {
                return null;
            }
            $scope = $scope[$part];
        }
        return $scope;
    }

    private static function all(): array
    {
        if (self::$values === null) {
            $loaded = is_file(self::CONFIG_FILE) ? require self::CONFIG_FILE : [];
            self::$values = is_array($loaded) ? $loaded : [];
        }
        return self::$values;
    }

    /**
     * Line-based parser for the legacy config/.env file. Deliberately does
     * NOT use parse_ini_file(): PHP 8 rejects the '#' comment lines that the
     * documented .env.example ships with, emits a warning per request and
     * silently discards every value. Accepts 'KEY=value', trims whitespace,
     * drops '#' / ';' comment lines, and unwraps a single pair of quotes.
     */
    private static function legacy(): array
    {
        if (self::$legacy === null) {
            self::$legacy = [];
            if (is_file(self::LEGACY_ENV_FILE) && is_readable(self::LEGACY_ENV_FILE)) {
                $lines = file(self::LEGACY_ENV_FILE, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
                foreach ($lines ?: [] as $line) {
                    $line = trim((string)$line);
                    if ($line === '' || $line[0] === '#' || $line[0] === ';' || $line[0] === '[') {
                        continue; // comments and ini section headers
                    }
                    $separator = strpos($line, '=');
                    if ($separator === false) {
                        continue;
                    }
                    $key = trim(substr($line, 0, $separator));
                    $value = trim(substr($line, $separator + 1));
                    if ($key === '' || ($key[0] ?? '') === '"' || str_contains($key, ' ')) {
                        continue;
                    }
                    if (strlen($value) >= 2
                        && (($value[0] === '"' && str_ends_with($value, '"'))
                            || ($value[0] === "'" && str_ends_with($value, "'")))) {
                        $value = substr($value, 1, -1);
                    }
                    self::$legacy[$key] = $value;
                }
            }
        }
        return self::$legacy;
    }
}
