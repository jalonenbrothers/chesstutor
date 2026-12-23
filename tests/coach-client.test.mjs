import test from 'node:test';
import assert from 'node:assert/strict';
import { CoachClient } from '../public/js/tutor/CoachClient.js';
import { buildTeachingContext, SCHEMA_VERSION } from '../public/js/tutor/TeachingContext.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const MOVED = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';

const practiceContext = () => buildTeachingContext({
  fen: START, mode: 'practice', lessonId: null, level: 'beginner',
  intent: 'question', question: 'What beginner idea should I practise?', revision: 7
});

const lessonContext = () => buildTeachingContext({
  fen: START, mode: 'lesson', lessonId: 'centre-pawn', level: 'beginner',
  intent: 'hint', question: 'Where should my first pawn go?', revision: 3
});

const replyFor = (context, overrides = {}) => ({
  message: 'White to move. Can you spot any threats?',
  mode: 'ai',
  context_id: context.context_id,
  schema_version: SCHEMA_VERSION,
  ...overrides
});

const clientWithFetch = handler => new CoachClient({ fetchImpl: handler });

/** State store the tests mutate DURING the in-flight request (P1). */
const liveBoard = () => ({
  revision: 7, fen: START, mode: 'practice', lessonId: null,
  playMove() { this.revision = 8; this.fen = MOVED; },
  switchMode() { this.revision = 9; this.mode = 'lesson'; }
});

test('a valid practice reply resolves for the still-current position', async () => {
  const built = practiceContext();
  const board = liveBoard();
  const client = clientWithFetch(async () => ({ ok: true, json: async () => replyFor(built.context) }));
  const result = await client.askCoach(built.context, { getCurrentState: () => board });
  assert.equal(result.ok, true);
  assert.equal(result.message, replyFor(built.context).message);
  assert.equal(result.mode, 'ai');
  assert.equal(result.contextId, built.context.context_id);
});

test('a lesson reply with a non-null lesson_id must not be falsely stale', async () => {
  const built = lessonContext();
  const board = { revision: 3, fen: START, mode: 'lesson', lessonId: 'centre-pawn' };
  const seen = {};
  const client = clientWithFetch(async (url, init) => {
    seen.body = JSON.parse(init.body);
    return { ok: true, json: async () => replyFor(built.context) };
  });
  const result = await client.askCoach(built.context, { getCurrentState: () => board });
  assert.equal(result.ok, true, 'correct current state must not be called stale');
  assert.equal(seen.body.context.lesson_id, 'centre-pawn');
});

test('the board changing DURING the request makes the reply stale (P1)', async () => {
  const built = practiceContext();
  const board = liveBoard();
  const client = clientWithFetch(async () => {
    board.playMove(); // the user moves while the request is pending
    return { ok: true, json: async () => replyFor(built.context) };
  });
  const result = await client.askCoach(built.context, { getCurrentState: () => board });
  assert.equal(result.ok, false, 'state captured at call time must not authorise the reply');
  assert.equal(result.error, 'stale');
});

test('undo-to-same-FEN, mode switch and lesson switch during flight are stale', async () => {
  const built = practiceContext();

  // generation bump with identical FEN (undo back to the same position)
  const afterUndo = liveBoard();
  const undoClient = clientWithFetch(async () => {
    afterUndo.revision = 8;
    return { ok: true, json: async () => replyFor(built.context) };
  });
  assert.equal((await undoClient.askCoach(built.context, { getCurrentState: () => afterUndo })).error, 'stale');

  // mode switch mid-flight
  const switched = liveBoard();
  const modeClient = clientWithFetch(async () => {
    switched.switchMode();
    return { ok: true, json: async () => replyFor(built.context) };
  });
  assert.equal((await modeClient.askCoach(built.context, { getCurrentState: () => switched })).error, 'stale');

  // lesson switch mid-flight
  const lesson = lessonContext();
  const lessonBoard = { revision: 3, fen: START, mode: 'lesson', lessonId: 'centre-pawn' };
  const lessonClient = clientWithFetch(async () => {
    lessonBoard.revision = 4;
    lessonBoard.lessonId = 'develop-knight';
    return { ok: true, json: async () => replyFor(lesson.context) };
  });
  assert.equal((await lessonClient.askCoach(lesson.context, { getCurrentState: () => lessonBoard })).error, 'stale');
});

test('response must carry the exact context id and schema version', async () => {
  const built = practiceContext();
  const board = liveBoard();
  const client = clientWithFetch(async () => ({ ok: true, json: async () => replyFor(built.context) }));
  assert.equal((await client.askCoach(built.context, { getCurrentState: () => board })).ok, true);

  const wrongId = clientWithFetch(async () => ({
    ok: true, json: async () => replyFor(built.context, { context_id: 'ctx-0-deadbeef' })
  }));
  assert.equal((await wrongId.askCoach(built.context, { getCurrentState: () => board })).error, 'stale');

  const missingId = clientWithFetch(async () => ({
    ok: true, json: async () => replyFor(built.context, { context_id: undefined })
  }));
  assert.equal((await missingId.askCoach(built.context, { getCurrentState: () => board })).ok, false);

  const wrongSchema = clientWithFetch(async () => ({
    ok: true, json: async () => replyFor(built.context, { schema_version: 99 })
  }));
  assert.equal((await wrongSchema.askCoach(built.context, { getCurrentState: () => board })).error, 'bad-payload');
});

test('malformed envelopes are refused, not rendered', async () => {
  const built = practiceContext();
  const board = liveBoard();
  for (const payload of [
    { message: '', mode: 'ai', context_id: built.context.context_id, schema_version: 1 },
    { message: 42, mode: 'ai', context_id: built.context.context_id, schema_version: 1 },
    { mode: 'ai', context_id: built.context.context_id, schema_version: 1 },
    { message: 'x', mode: 'made-up', context_id: built.context.context_id, schema_version: 1 },
    { message: 'x', mode: 'error', context_id: built.context.context_id, schema_version: 1 }
  ]) {
    const client = clientWithFetch(async () => ({ ok: true, json: async () => payload }));
    const result = await client.askCoach(built.context, { getCurrentState: () => board });
    assert.equal(result.ok, false, JSON.stringify(payload));
  }
});

test('429/503 envelopes surface their safe student copy and retry hint (P2-G)', async () => {
  const built = practiceContext();
  const board = liveBoard();
  const dailyLimited = {
    message: 'You have used today’s coach questions. Offline hints, lessons and analysis still work — new questions unlock tomorrow!',
    mode: 'error', context_id: '', schema_version: 1, retry_after_seconds: 85826
  };
  let calls = 0;
  const limited = clientWithFetch(async () => {
    calls += 1;
    return { ok: false, status: 429, json: async () => dailyLimited };
  });
  const result = await limited.askCoach(built.context, { getCurrentState: () => board });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'http-429');
  assert.equal(result.serverMessage, dailyLimited.message, 'the bounded student copy rides along');
  assert.equal(result.retryAfterSeconds, 85826, 'the honest day-bounded hint rides along');
  assert.equal(calls, 1, 'a paid endpoint is never auto-retried');

  const resting = {
    message: 'Coach Pip is resting for a moment. Offline hints, lessons and board analysis still work.',
    mode: 'error', context_id: '', schema_version: 1
  };
  const unavailable = clientWithFetch(async () => ({ ok: false, status: 503, json: async () => resting }));
  const rest = await unavailable.askCoach(built.context, { getCurrentState: () => board });
  assert.equal(rest.error, 'http-503');
  assert.equal(rest.serverMessage, resting.message);
  assert.equal(rest.retryAfterSeconds, undefined, 'no retry hint is invented on 503');
});

test('envelope trust is defensive: oversized, malformed or bogus fields degrade', async () => {
  const built = practiceContext();
  const board = liveBoard();
  const hostile = [
    { ...{}, message: 'x'.repeat(401), retry_after_seconds: 30 },           // oversized copy
    { message: 'looks fine\x1B[31mred\x1B[39m', retry_after_seconds: 30 },  // control chars hidden in copy
    { message: ['not', 'a', 'string'], retry_after_seconds: 30 },           // wrong type
    { message: 'fine', retry_after_seconds: 999999999 },                    // unbounded hint
    { message: 'fine', retry_after_seconds: 0 },                             // non-positive hint
    { message: 'fine', retry_after_seconds: '30s' }                         // wrong type hint
  ];
  for (const payload of hostile) {
    const client = clientWithFetch(async () => ({ ok: false, status: 429, json: async () => payload }));
    const result = await client.askCoach(built.context, { getCurrentState: () => board });
    assert.equal(result.error, 'http-429');
    if (payload.message === 'fine') {
      assert.equal(result.serverMessage, 'fine', 'valid copy still renders');
      assert.equal(result.retryAfterSeconds, undefined, `the invalid hint is dropped: ${JSON.stringify(payload.retry_after_seconds)}`);
    } else {
      assert.equal(result.serverMessage, undefined, `the invalid copy is dropped: ${JSON.stringify(payload.message).slice(0, 40)}`);
    }
  }
  // statuses without an interesting envelope keep the plain transport error
  const rejected = clientWithFetch(async () => ({
    ok: false, status: 429,
    json: async () => { throw new SyntaxError('not json'); }
  }));
  assert.equal((await rejected.askCoach(built.context, { getCurrentState: () => board })).error, 'http-429');
  const forbidden = clientWithFetch(async () => ({
    ok: false, status: 403, json: async () => ({ message: 'AI coaching is unavailable for this request.', mode: 'error' })
  }));
  const denied = await forbidden.askCoach(built.context, { getCurrentState: () => board });
  assert.equal(denied.error, 'http-403');
  assert.equal(denied.serverMessage, undefined, 'copy is only mapped for the documented 429/503 envelopes');
});

test('transport and abort failures surface typed errors; the signal is forwarded', async () => {
  const built = practiceContext();
  const board = liveBoard();

  const failing = clientWithFetch(async () => { throw new TypeError('network down'); });
  assert.equal((await failing.askCoach(built.context, { getCurrentState: () => board })).error, 'unreachable');

  const http500 = clientWithFetch(async () => ({ ok: false, status: 500 }));
  assert.equal((await http500.askCoach(built.context, { getCurrentState: () => board })).error, 'http-500');

  const aborted = clientWithFetch(async () => {
    const error = new DOMException('The operation was aborted.', 'AbortError');
    throw error;
  });
  assert.equal((await aborted.askCoach(built.context, { getCurrentState: () => board })).error, 'aborted');

  const signalSeen = new AbortController();
  const spying = clientWithFetch(async (url, init) => {
    assert.equal(init.signal, signalSeen.signal, 'AbortSignal forwarded to fetch');
    return { ok: true, json: async () => replyFor(built.context) };
  });
  assert.equal((await spying.askCoach(built.context,
    { getCurrentState: () => board, signal: signalSeen.signal })).ok, true);
});

test('invalid or missing state lookups are refused before anything renders', async () => {
  const built = practiceContext();
  let calls = 0;
  const client = clientWithFetch(async () => { calls += 1; return { ok: true, json: async () => replyFor(built.context) }; });
  assert.equal((await client.askCoach(built.context, { getCurrentState: () => ({}) })).error, 'invalid-state');
  assert.equal((await client.askCoach(built.context)).error, 'invalid-state');
  assert.equal((await client.askCoach(built.context,
    { getCurrentState: () => ({ ...liveBoard(), revision: -1 }) })).error, 'invalid-state');
  assert.equal((await client.askCoach(built.context,
    { getCurrentState: () => ({ ...liveBoard(), fen: '' }) })).error, 'invalid-state');
  // a state lookup that starts failing AFTER the network reply is stale, never rendered
  let lookups = 0;
  const glitchy = clientWithFetch(async () => ({ ok: true, json: async () => replyFor(built.context) }));
  assert.equal((await glitchy.askCoach(built.context, {
    getCurrentState: () => { lookups += 1; return lookups <= 1 ? liveBoard() : undefined; }
  })).error, 'stale');
  assert.equal(lookups, 2, 'one request: one lookup before send, one on arrival');
});
