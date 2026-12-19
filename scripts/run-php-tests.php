<?php
declare(strict_types=1);

/**
 * Tiny dependency-free PHP test runner for tests-php/*.test.php — each test
 * file registers callbacks with t(name, fn) and the runner reports a summary,
 * exiting non-zero when anything fails. Run via `npm run test:php`.
 */

$tests = [];

function t(string $name, callable $fn): void
{
    global $tests;
    $tests[] = [$name, $fn];
}

function check(bool $condition, string $message): void
{
    if (!$condition) {
        throw new RuntimeException($message);
    }
}

foreach (glob(__DIR__ . '/../tests-php/*.test.php') as $file) {
    require $file;
}

$failures = 0;
foreach ($tests as [$name, $fn]) {
    try {
        $fn();
        echo "  ok   {$name}\n";
    } catch (Throwable $e) {
        $failures++;
        echo "  FAIL {$name}: {$e->getMessage()}\n";
    }
}
echo 'php tests: ' . count($tests) . ' run, ' . $failures . " failed\n";
exit($failures === 0 ? 0 : 1);
