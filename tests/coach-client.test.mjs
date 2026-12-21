import test from 'node:test';
import assert from 'node:assert/strict';
import { CoachClient } from '../public/js/tutor/CoachClient.js';
import { buildTeachingContext, SCHEMA_VERSION } from '../public/js/tutor/TeachingContext.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const practiceContext = () => buildTeachingContext({
  fen: START, mode: 'practice', lessonId: null, level: 'beginner',
  intent: 'question', question: 'What beginner idea should I practise?', revision: 7
});

const lessonContext = () => buildTeachingContext({
  fen: START, mode: 'lesson', lessonId: 'centre-pawn', level: 'beginner',
  intent: 'hint', question: 'Where should my first pawn go?', revision: 3
});

const practiceState = () => ({ revision: 7, fen: START, mode: 'practice', lessonId: null });
const lessonState = () => ({ revision: 3, fen: START, mode: 'lesson', lessonId: 'centre-pawn' });

const replyFor = (context, overrides = {}) => ({
  message: 'White to move. Can you spot any threats?',
  mode: 'ai',
  context_id: context.context_id,
  schema_version: SCHEMA_VERSION,
  ...overrides
});

const clientWithFetch = (handler) => new CoachClient({ fetchImpl: handler });

test('a valid practice reply resolves for the still-current position', async () => {
  const built = practiceContext();
  const client = clientWithFetch(async () => ({
    ok: true,
    json: async () => replyFor(built.context)
  }));
  const result = await client.askCoach(built.context, practiceState());
  assert.equal(result.ok, true);
  assert.equal(result.message, replyFor(built.context).message);
  assert.equal(result.mode, 'ai');
  assert.equal(result.contextId, built.context.context_id);
});

test('a lesson reply with a non-null lesson_id must not be falsely stale (P1-D)', async () => {
  const built = lessonContext();
  const seen = {};
  const client = clientWithFetch(async (url, init) => {
    seen.body = JSON.parse(init.body);
    return { ok: true, json: async () => replyFor(built.context) };
  });
  const result = await client.askCoach(built.context, lessonState());
  assert.equal(result.ok, true, 'correct current state must not be called stale');
  assert.equal(seen.body.context.lesson_id, 'centre-pawn');
});

test('replies for moved-on, switched-mode and switched-lesson boards are discarded', async () => {
  const built = practiceContext();
  const client = clientWithFetch(async () => ({ ok: true, json: async () => replyFor(built.context) }));
  assert.equal((await client.askCoach(built.context, { ...practiceState(), revision: 8 })).error, 'stale');
  assert.equal((await client.askCoach(built.context, { ...practiceState(), mode: 'lesson', lessonId: null })).error, 'stale');
  assert.equal((await client.askCoach(built.context, { ...practiceState(), lessonId: 'centre-pawn' })).error, 'stale');

  const lesson = lessonContext();
  const lessonClient = clientWithFetch(async () => ({ ok: true, json: async () => replyFor(lesson.context) }));
  assert.equal((await lessonClient.askCoach(lesson.context, { ...lessonState(), lessonId: 'another-lesson' })).error, 'stale');
});

test('response must carry the exact context id and schema version', async () => {
  const built = practiceContext();
  const client = clientWithFetch(async () => ({ ok: true, json: async () => replyFor(built.context) }));
  assert.equal((await client.askCoach(built.context, practiceState())).ok, true);

  const wrongId = clientWithFetch(async () => ({
    ok: true, json: async () => replyFor(built.context, { context_id: 'ctx-0-deadbeef' })
  }));
  assert.equal((await wrongId.askCoach(built.context, practiceState())).error, 'stale');

  const missingId = clientWithFetch(async () => ({
    ok: true, json: async () => replyFor(built.context, { context_id: undefined })
  }));
  assert.equal((await missingId.askCoach(built.context, practiceState())).ok, false);

  const wrongSchema = clientWithFetch(async () => ({
    ok: true, json: async () => replyFor(built.context, { schema_version: 99 })
  }));
  assert.equal((await wrongSchema.askCoach(built.context, practiceState())).error, 'bad-payload');
});

test('malformed envelopes are refused, not rendered', async () => {
  const built = practiceContext();
  for (const payload of [
    { message: '', mode: 'ai', context_id: built.context.context_id, schema_version: 1 },
    { message: 42, mode: 'ai', context_id: built.context.context_id, schema_version: 1 },
    { mode: 'ai', context_id: built.context.context_id, schema_version: 1 },
    { message: 'x', mode: 'made-up', context_id: built.context.context_id, schema_version: 1 },
    { message: 'x', mode: 'error', context_id: built.context.context_id, schema_version: 1 }
  ]) {
    const client = clientWithFetch(async () => ({ ok: true, json: async () => payload }));
    const result = await client.askCoach(built.context, practiceState());
    assert.equal(result.ok, false, JSON.stringify(payload));
  }
});

test('transport and abort failures surface typed errors without stale UI writes', async () => {
  const built = practiceContext();
  const failing = clientWithFetch(async () => { throw new TypeError('network down'); });
  assert.equal((await failing.askCoach(built.context, practiceState())).error, 'unreachable');

  const http500 = clientWithFetch(async () => ({ ok: false, status: 500 }));
  assert.equal((await http500.askCoach(built.context, practiceState())).error, 'http-500');

  const aborted = clientWithFetch(async (url, init) => {
    const error = new Error('The operation was aborted');
    error.name = 'AbortError';
    throw error;
  });
  const result = await aborted.askCoach(built.context, practiceState());
  assert.equal(result.error, 'aborted');

  // the signal must actually be forwarded to fetch
  const signalSeen = new AbortController();
  const spying = clientWithFetch(async (url, init) => {
    assert.equal(init.signal, signalSeen.signal, 'AbortSignal forwarded to fetch');
    return { ok: true, json: async () => replyFor(built.context) };
  });
  assert.equal((await spying.askCoach(built.context, { ...practiceState(), signal: signalSeen.signal })).ok, true);
});

test('invalid current state is refused before any request is sent', async () => {
  const built = practiceContext();
  let calls = 0;
  const client = clientWithFetch(async () => { calls += 1; return { ok: true, json: async () => replyFor(built.context) }; });
  assert.equal((await client.askCoach(built.context, {})).error, 'invalid-state');
  assert.equal((await client.askCoach(built.context, { revision: 7 })).error, 'invalid-state');
  assert.equal((await client.askCoach(built.context, { ...practiceState(), revision: -1 })).error, 'invalid-state');
  assert.equal(calls, 0, 'no request leaves the client for invalid state');
});
