<?php
declare(strict_types=1);

require_once __DIR__ . '/TutorPrompt.php';

/**
 * Validates the model's structured reply against the narrow contract: exact
 * schema, bound context id, enum-checked fields, and — most importantly —
 * fact/move references that must exist inside the validated context that was
 * sent. Nothing the model invents can survive into the rendered message,
 * and no model prose is ever parsed into chess moves.
 */
final class TutorReplyValidator
{
    /**
     * @param array<string, mixed> $reply raw decoded model JSON
     * @param array<string, mixed> $context the validated context it must answer
     * @return array<string, mixed> the cleaned reply
     * @throws TutorProviderException on any violation
     */
    public static function validate(array $reply, array $context): array
    {
        $allowed = ['schema_version', 'context_id', 'style', 'selected_fact_ids', 'suggested_move_ids', 'question_id', 'next_action'];
        $unknown = array_diff(array_keys($reply), $allowed);
        if ($unknown !== []) {
            throw new TutorProviderException('reply_unknown_keys', 422, 'unknown keys: ' . implode(',', $unknown));
        }
        if (($reply['schema_version'] ?? null) !== TutorPrompt::REPLY_SCHEMA_VERSION) {
            throw new TutorProviderException('reply_schema_version', 422, 'unsupported reply schema_version');
        }
        if (($reply['context_id'] ?? null) !== $context['context_id']) {
            throw new TutorProviderException('reply_context_mismatch', 422, 'reply bound to a different context');
        }
        if (!is_string($reply['style'] ?? null) || !in_array($reply['style'], TutorPrompt::STYLES, true)) {
            throw new TutorProviderException('reply_style', 422, 'unknown style');
        }
        if (!is_string($reply['next_action'] ?? null) || !in_array($reply['next_action'], TutorPrompt::NEXT_ACTIONS, true)) {
            throw new TutorProviderException('reply_next_action', 422, 'unknown next action');
        }
        if (!is_string($reply['question_id'] ?? null)
            || ($reply['question_id'] !== '' && !isset(TutorPrompt::QUESTION_BANK[$reply['question_id']]))) {
            throw new TutorProviderException('reply_question', 422, 'unknown question id');
        }
        foreach (['selected_fact_ids', 'suggested_move_ids'] as $listKey) {
            $list = $reply[$listKey] ?? null;
            if (!is_array($list)) {
                throw new TutorProviderException('reply_' . $listKey, 422, 'must be an array');
            }
            if (in_array($listKey, ['selected_fact_ids'], true) && count($list) > 5) {
                throw new TutorProviderException('reply_' . $listKey, 422, 'too many ids');
            }
            if (in_array($listKey, ['suggested_move_ids'], true) && count($list) > 3) {
                throw new TutorProviderException('reply_' . $listKey, 422, 'too many ids');
            }
            $known = $listKey === 'selected_fact_ids'
                ? array_column($context['facts'], 'id')
                : array_column($context['advisory_moves'], 'id');
            if (count($list) !== count(array_unique($list))) {
                throw new TutorProviderException('reply_' . $listKey, 422, 'duplicate ids');
            }
            foreach ($list as $id) {
                if (!is_string($id) || !in_array($id, $known, true)) {
                    throw new TutorProviderException('reply_' . $listKey, 422, 'id not in context: not \"' . substr((string)$id, 0, 20) . '"');
                }
            }
        }
        return [
            'schema_version' => 1,
            'context_id' => $reply['context_id'],
            'style' => $reply['style'],
            'selected_fact_ids' => $reply['selected_fact_ids'],
            'suggested_move_ids' => $reply['suggested_move_ids'],
            'question_id' => $reply['question_id'],
            'next_action' => $reply['next_action']
        ];
    }
}
