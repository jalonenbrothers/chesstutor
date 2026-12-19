import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { evaluateObjective } from '../public/js/lessons/ObjectiveEvaluator.js';

const legalFrom = (fen, san) => {
  const probe = new Chess(fen);
  const move = probe.move(san);
  return { from: move.from, to: move.to, san: move.san, promotion: move.promotion ?? null };
};

const centre = { kind: 'allowed_san', moves: ['e4', 'd4'] };
const promotion = { kind: 'promotion', target: 'a8' };

test('illegal input is reported as illegal without any chess claims', () => {
  assert.deepEqual(evaluateObjective(centre, null), { outcome: 'illegal' });
  assert.deepEqual(evaluateObjective(promotion, undefined), { outcome: 'illegal' });
});

test('lesson 1 accepts both e4 and d4', () => {
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  assert.equal(evaluateObjective(centre, legalFrom(start, 'e4')).outcome, 'success');
  assert.equal(evaluateObjective(centre, legalFrom(start, 'd4')).outcome, 'success');
});

test('a legal but off-objective move is legal_other, never a blunder', () => {
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  for (const san of ['a3', 'Nf3', 'h4']) {
    assert.equal(evaluateObjective(centre, legalFrom(start, san)).outcome, 'legal_other', san);
  }
});

test('promotion objective: any promoted piece to the target square succeeds', () => {
  const fen = '4k3/P7/8/8/8/8/8/4K3 w - - 0 1';
  for (const san of ['a8=Q', 'a8=R', 'a8=B', 'a8=N']) {
    assert.equal(evaluateObjective(promotion, legalFrom(fen, san)).outcome, 'success', san);
  }
});

test('promotion objective: sideways king moves and pawn pushes do not count', () => {
  const fen = '4k3/P7/8/8/8/8/8/4K3 w - - 0 1';
  assert.equal(evaluateObjective(promotion, legalFrom(fen, 'Kd2')).outcome, 'legal_other');
});

test('unsupported objective kinds fail closed', () => {
  assert.throws(() => evaluateObjective({ kind: 'eval_js', code: 'x' }, { san: 'e4' }), /Unsupported/);
  assert.throws(() => evaluateObjective(null, { san: 'e4' }), /Unsupported/);
});
