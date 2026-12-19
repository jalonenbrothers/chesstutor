<?php
declare(strict_types=1);

/**
 * Domain exception with a stable error code and a *pre-approved* user-facing
 * message. Unexpected exceptions (engine bugs, connectivity surprises) must
 * never leak their internal text into responses; only instances of this
 * class carry a message cleared for browser display.
 */
final class TutorProviderException extends RuntimeException
{
    public const CODE_TIMEOUT = 'tutor_timeout';
    public const CODE_UNREACHABLE = 'tutor_unreachable';
    public const CODE_RATE_LIMITED = 'tutor_rate_limited';
    public const CODE_NO_PROVIDER = 'tutor_no_provider';
    public const CODE_BAD_RESPONSE = 'tutor_bad_response';
    public const CODE_REQUEST_FAILED = 'tutor_unavailable';

    /** Stable error codes the client may render verbatim. */
    private const CLIENT_MESSAGES = [
        self::CODE_TIMEOUT => 'The tutor provider timed out. Free models can be slow right now — try again, or pick a specific model if this repeats.',
        self::CODE_UNREACHABLE => 'The tutor provider could not be reached. Check your connection and try again.',
        self::CODE_RATE_LIMITED => 'The tutor provider is rate limiting us. Wait a moment and try again.',
        self::CODE_NO_PROVIDER => 'No tutor provider is currently available for this model. Try again soon or pick a specific model.',
        self::CODE_BAD_RESPONSE => 'The tutor provider returned something we could not use. Please try again.',
        self::CODE_REQUEST_FAILED => 'The AI tutor could not respond. Please try again later.'
    ];

    public function __construct(
        public readonly string $errorCode,
        public readonly int $httpStatus = 0,
        string $internalMessage = ''
    ) {
        parent::__construct($internalMessage !== '' ? $internalMessage : $this->clientMessage());
    }

    /** Message safe to show to a browser user, matched to the stable code. */
    public function clientMessage(): string
    {
        return self::CLIENT_MESSAGES[$this->errorCode] ?? self::CLIENT_MESSAGES[self::CODE_REQUEST_FAILED];
    }
}
