import test from 'node:test';
import assert from 'node:assert/strict';
import { practiceHint } from '../public/js/tutor/PracticeHints.js';
import { positionFacts } from '../public/js/analysis/PositionFacts.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const MATE_IN_ONE = '4k3/8/4K3/8/8/8/8/7R w - - 0 1'; // Rh8#
const CHECKED = 'rnbqkbnr/ppp1pppp/8/1B1p4/4P3/8/PPPP1PPP/RNBQK1NR b KQkq - 0 1'; // Bb5+ checks black
const HANGING = '4k3/8/8/3q4/8/8/3R4/4K3 w - - 0 1'; // Rxd5 possible

const analysisFor = (fen, san, from, to) => ({
  ok: true, fen, engineVersion: 'MockFish', depth: 9, elapsedMs: 10,
  lines: [{ pv: [{ uci: `${from}${to}`, san, from, to }] }]
});

test('level 1 is conceptual: quiet, check, capture and mate positions', () => {
  const quiet = practiceHint({ facts: positionFacts(START), level: 1 });
  assert.match(quiet.text, /centre/i);
  assert.deepEqual(quiet.squares, []);
  assert.deepEqual(quiet.arrows, []);

  const checked = practiceHint({ facts: positionFacts(CHECKED), level: 1 });
  assert.match(checked.text, /check/i);
  assert.deepEqual(checked.squares, []);

  const capture = practiceHint({ facts: positionFacts(HANGING), level: 1 });
  assert.match(capture.text, /capture/i);
  assert.deepEqual(capture.squares, []);

  const mate = practiceHint({ facts: positionFacts(MATE_IN_ONE), level: 1 });
  assert.match(mate.text, /wins the game/i);
  assert.equal(/\b[RQKBN]?h8#?\b/i.test(mate.text), false, 'no SAN at level 1');
  assert.equal(mate.text.includes('h8'), false, 'no answer coordinates at level 1');
  assert.deepEqual(mate.squares, []);
});

test('level 2 is meaningfully stronger and never highlights the answer', () => {
  const mate = practiceHint({ facts: positionFacts(MATE_IN_ONE), level: 2 });
  assert.ok(mate.squares.length > 0, 'mate level 2 marks the attacking pieces');
  assert.ok(!mate.squares.includes('h8'), 'the mate destination is never marked');
  assert.equal(mate.text.includes('Rh8'), false, 'no SAN at level 2');

  const capture = practiceHint({ facts: positionFacts(HANGING), level: 2 });
  assert.deepEqual(capture.squares, ['d5'], 'capture level 2 marks the verified target');

  const quiet = practiceHint({ facts: positionFacts(START), level: 2 });
  assert.ok(quiet.text.length > practiceHint({ facts: positionFacts(START), level: 1 }).text.length,
    'quiet level 2 falls back to a stronger text clue');
  assert.deepEqual(quiet.squares, []);
  assert.notEqual(quiet.text, practiceHint({ facts: positionFacts(START), level: 1 }).text,
    'levels 1 and 2 must be distinguishable even in quiet positions');
});

test('level 3 reveals: verified mate SAN, or advisory engine move, or an honest no', () => {
  const mate = practiceHint({ facts: positionFacts(MATE_IN_ONE), level: 3 });
  assert.match(mate.text, /Rh8#/);
  assert.deepEqual(mate.arrows, [{ type: 'info', from: 'h1', to: 'h8' }]);

  const engineBacked = practiceHint({
    facts: positionFacts(START), analysis: analysisFor(START, 'e4', 'e2', 'e4'), level: 3
  });
  assert.match(engineBacked.text, /e4/);
  assert.match(engineBacked.text, /suggestion/i, 'engine advice is advisory wording');
  assert.deepEqual(engineBacked.arrows, [{ type: 'info', from: 'e2', to: 'e4' }]);

  const honest = practiceHint({ facts: positionFacts(START), analysis: null, level: 3 });
  assert.match(honest.text, /will not guess/i, 'no invented candidate move');
  assert.deepEqual(honest.arrows, []);
});

test('terminal positions never coach a next move at any level', () => {
  const mated = positionFacts('4k3/8/8/8/8/8/8/4K2R b - - 0 1'); // already mated? verify via facts
  const dead = mated.checkmate || mated.stalemate || mated.draw
    ? mated
    : positionFacts('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1'); // stalemate fixture fallback
  for (const level of [1, 2, 3]) {
    const hint = practiceHint({ facts: dead, level });
    assert.match(hint.text, /finished/i, `level ${level} respects a finished game`);
    assert.deepEqual(hint.squares, []);
    assert.deepEqual(hint.arrows, []);
  }
});

test('an analysis for a different FEN is never consulted', () => {
  const hint = practiceHint({ facts: positionFacts(START), analysis: analysisFor(MATE_IN_ONE, 'Rh8#', 'h1', 'h8'), level: 3 });
  assert.match(hint.text, /will not guess/i, 'foreign-FEN engine lines are ignored');
});
