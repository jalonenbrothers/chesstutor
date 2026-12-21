import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTeachingContext, deriveFactRecords, deriveAdvisoryMoves, matchesContext,
  FACT_KINDS, FACT_SOURCES, CONFIDENCE, INTENTS, SCHEMA_VERSION
} from '../public/js/tutor/TeachingContext.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const baseInput = () => ({
  fen: START, mode: 'practice', question: 'What beginner idea should I practise?', revision: 7
});

test('context building is fully deterministic for identical inputs', () => {
  const a = buildTeachingContext(baseInput());
  const b = buildTeachingContext(baseInput());
  assert.equal(a.ok, true);
  assert.deepEqual(a, b, 'two calls with the same input must be identical');
  assert.equal(a.context.schema_version, SCHEMA_VERSION);
  assert.match(a.context.context_id, /^ctx-7-[0-9a-f]{8}$/);
});

test('the board revision, mode and lesson are bound into the context id', () => {
  const a = buildTeachingContext(baseInput());
  const moved = buildTeachingContext({ ...baseInput(), revision: 8 });        // any move/undo
  const otherMode = buildTeachingContext({ ...baseInput(), mode: 'lesson' }); // mode switch
  const withLesson = buildTeachingContext({ ...baseInput(), lessonId: 'centre-pawn' });
  const otherQuestion = buildTeachingContext({ ...baseInput(), question: 'Different?' });
  const ids = new Set([a, moved, otherMode, withLesson, otherQuestion].map(x => x.context.context_id));
  assert.equal(ids.size, 5, 'every changed input yields a new context id');
  assert.ok(matchesContext(a.context, { revision: 7, fen: START, mode: 'practice' }));
  assert.equal(matchesContext(a.context, { revision: 8, fen: START, mode: 'practice' }), false);
  assert.equal(matchesContext(a.context, { revision: 7, fen: START, mode: 'guided' }), false);
});

test('invalid fens, questions, modes and lessons are rejected', () => {
  assert.equal(buildTeachingContext({ ...baseInput(), fen: '8/8 w - - 0 1' }).ok, false);
  assert.equal(buildTeachingContext({ ...baseInput(), fen: 42 }).ok, false);
  assert.equal(buildTeachingContext({ ...baseInput(), fen: '' }).ok, false);
  assert.equal(buildTeachingContext({ ...baseInput(), fen: 'x'.repeat(1000) }).ok, false);
  assert.equal(buildTeachingContext({ ...baseInput(), question: '' }).ok, false);
  assert.equal(buildTeachingContext({ ...baseInput(), question: 'a'.repeat(201) }).ok, false);
  assert.equal(buildTeachingContext({ ...baseInput(), question: 'use <b>html</b> here' }).ok, false);
  assert.equal(buildTeachingContext({ ...baseInput(), question: 'bad\x00char' }).ok, false);
  assert.equal(buildTeachingContext({ ...baseInput(), intent: 'do_thing' }).ok, false);
  assert.equal(buildTeachingContext({ ...baseInput(), mode: '' }).ok, false);
  assert.equal(buildTeachingContext({ ...baseInput(), lessonId: 'Not A Valid Id!' }).ok, false);
  assert.equal(buildTeachingContext({ ...baseInput(), revision: -1 }).ok, false);
});

test('fact records are bounded, enum-scoped and exactly worded', () => {
  const mateContext = buildTeachingContext({
    fen: '4k3/8/4K3/8/8/8/8/7R w - - 0 1', mode: 'practice', revision: 3,
    question: 'How can I finish the game?'
  });
  const facts = mateContext.context.facts;
  assert.ok(facts.length <= 10);
  assert.equal(facts[0].kind, 'side_to_move');
  for (const fact of facts) {
    assert.ok(FACT_KINDS.includes(fact.kind), 'kind within enum');
    assert.ok(FACT_SOURCES.includes(fact.source), 'source within enum');
    assert.ok(CONFIDENCE.includes(fact.confidence), 'confidence within enum');
    assert.ok(fact.text.length <= 160, 'fact text bounded');
    assert.ok(!/[<>]/.test(fact.text), 'no markup in fact text');
    assert.equal(fact.confidence, 'exact', 'positionFacts are exactly verified');
  }
  const kinds = facts.map(fact => fact.kind);
  assert.ok(kinds.includes('mate_in_one'));
  assert.ok(!kinds.includes('free_capture'), 'no free-capture claims survive');
  // fact ids are dense and sequential
  assert.deepEqual(facts.map(f => f.id), facts.map((_, i) => `f${i + 1}`));
});

test('the mate move itself is never spoken in fact text', () => {
  const context = buildTeachingContext({
    fen: '4k3/8/4K3/8/8/8/8/7R w - - 0 1', mode: 'practice', revision: 1, question: 'help'
  });
  for (const fact of context.context.facts) {
    assert.ok(!fact.text.includes('Rh8#'), 'the mate answer must not leak as fact');
  }
});

test('advisory moves come from engine output only, capped and labelled', () => {  const offline = buildTeachingContext(baseInput());
  assert.equal(offline.context.engine, null); // no engine required
  assert.deepEqual(offline.context.advisory_moves, []);

  const analysis = {
    ok: true, fen: START, engineVersion: 'MockFish', elapsedMs: 12, depth: 9,
    lines: [
      { pv: [{ uci: 'e2e4', san: 'e4' }, { uci: 'e7e5', san: 'e5' }] },
      { pv: [{ uci: 'd2d4', san: 'd4' }] },
      { pv: [{ uci: 'g1f3', san: 'Nf3' }, { uci: 'b8c6', san: 'Nc6' }, { uci: 'f1c4', san: 'Bc4' }] },
      { pv: [{ uci: 'c2c4', san: 'c4' }] } // beyond the cap
    ]
  };
  const withEngine = buildTeachingContext({ ...baseInput(), analysis });
  assert.equal(withEngine.context.engine.engine, 'MockFish');
  assert.equal(withEngine.context.advisory_moves.length, 3, 'capped at 3');
  for (const move of withEngine.context.advisory_moves) {
    assert.equal(move.source, 'stockfish');
    assert.equal(move.confidence, 'advisory'); // never presented as fact
    assert.ok(move.uci && move.san, 'advisory moves carry both notations');
  }
  assert.equal(withEngine.context.advisory_moves[0].san, 'e4');
  assert.deepEqual(withEngine.context.advisory_moves[0].continuation, ['e5']);
  assert.equal(withEngine.context.advisory_moves[2].continuation.length, 2, 'continuation capped at 2 plies');
});

test('deriveFactRecords handles illegal positions and empty boards gracefully', () => {
  assert.deepEqual(deriveFactRecords({ legal: false }), []);
  const empty = buildTeachingContext({ fen: '8/2k5/8/8/8/2K5/8/8 w - - 0 1', mode: 'practice', revision: 1, question: 'q' });
  assert.ok(empty.ok);
  assert.ok(empty.context.facts.some(fact => fact.kind === 'insufficient_material'));
});

test('intents stay inside the closed enum', () => {
  assert.deepEqual([...INTENTS], ['explain', 'hint', 'question', 'encourage']);
  for (const intent of INTENTS) {
    assert.equal(buildTeachingContext({ ...baseInput(), intent }).ok, true, intent);
  }
});

test('question limits share the code-point+byte policy with PHP (P2)', () => {  assert.equal(buildTeachingContext({ ...baseInput(), question: 'ä'.repeat(200) }).ok, true,
    '200 code points always fit (400 bytes <= the 600-byte cap)');
  assert.equal(buildTeachingContext({ ...baseInput(), question: 'ä'.repeat(201) }).ok, false,
    '201 code points are over the cap');
  assert.equal(buildTeachingContext({ ...baseInput(), question: '🐎'.repeat(100) }).ok, true,
    '100 astral code points fit (400 bytes)');
  assert.equal(buildTeachingContext({ ...baseInput(), question: '🐎'.repeat(150) }).ok, true,
    '150 astral code points fit exactly the 600-byte cap');
  assert.equal(buildTeachingContext({ ...baseInput(), question: '🐎'.repeat(151) }).ok, false,
    '151 astral code points exceed the 600-byte cap');
  assert.equal(buildTeachingContext({ ...baseInput(),
    question: `${'ม'.repeat(100)}${'a'.repeat(100)}` }).ok, true,
    '200 mixed-script code points at 400 bytes fit');
});

test('analysis from another FEN is ignored wholesale (P2)', () => {
  const analysis = {
    ok: true, fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
    engineVersion: 'Stockfish', elapsedMs: 5, depth: 9,
    lines: [{ pv: [{ uci: 'e7e5', san: 'e5' }] }]
  };
  const context = buildTeachingContext({ fen: START, mode: 'practice', question: 'q', analysis });
  assert.equal(context.ok, true);
  assert.equal(context.context.engine, null, 'provenance only for analysis of the requested FEN');
  assert.deepEqual(context.context.advisory_moves, [], 'moves from a foreign FEN never ride along');
});

test('analysis without verified lines is ignored', () => {
  const context = buildTeachingContext({
    fen: START, mode: 'practice', question: 'q',
    analysis: { ok: true, fen: START, engineVersion: 'x', depth: 9, elapsedMs: 1 }
  });
  assert.equal(context.ok, true);
  assert.equal(context.context.engine, null);
  assert.deepEqual(context.context.advisory_moves, []);
});

test('early hint levels never leak the engine move (P2)', () => {
  const mateFen = '4k3/8/4K3/8/8/8/8/7R w - - 0 1';
  const analysis = {
    ok: true, fen: mateFen, engineVersion: 'MockFish', elapsedMs: 12, depth: 9,
    lines: [{ pv: [{ uci: 'h1h8', san: 'Rh8#' }] }]
  };
  for (const hintLevel of [undefined, 1, 2]) {
    const hint = buildTeachingContext({
      fen: mateFen, mode: 'practice', intent: 'hint', hintLevel, question: 'help', analysis
    });
    assert.equal(hint.ok, true);
    assert.deepEqual(hint.context.advisory_moves, [],
      `hint level ${hintLevel ?? 'default'} must not carry the mate move to the model or fallback`);
    assert.equal(hint.context.engine.engine, 'MockFish', 'engine provenance may still show');
  }
  const reveal = buildTeachingContext({
    fen: mateFen, mode: 'practice', intent: 'hint', hintLevel: 3, question: 'help', analysis
  });
  assert.equal(reveal.context.advisory_moves.length, 1, 'the reveal level may carry the move');
  assert.equal(reveal.context.advisory_moves[0].san, 'Rh8#');

  // explain intent is a full-position readout, not a hint ladder
  const explain = buildTeachingContext({ fen: mateFen, mode: 'practice', question: 'q', analysis });
  assert.equal(explain.context.advisory_moves.length, 1);

  assert.equal(buildTeachingContext({
    fen: START, mode: 'practice', intent: 'hint', hintLevel: 4, question: 'q'
  }).ok, false, 'hint levels stay within 1-3');
});
