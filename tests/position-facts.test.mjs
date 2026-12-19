import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { positionFacts } from '../public/js/analysis/PositionFacts.js';
import { teachingFeedback } from '../public/js/analysis/TeachingFeedback.js';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

test('mate in one is found exactly where it exists, and only there', () => {
  const mate = positionFacts('4k3/8/4K3/8/8/8/8/7R w - - 0 1'); // Rh8#
  assert.deepEqual(mate.mateInOne.map(m => m.san), ['Rh8#']);
  assert.equal(mate.mateInOne[0].checkmate, true);

  const quiet = positionFacts(START);
  assert.deepEqual(quiet.mateInOne, []);
  const almost = positionFacts('4k3/8/4K3/8/8/8/8/7R b - - 0 1'); // black to move, king can move
  assert.equal(almost.checkmate, false);
  assert.deepEqual(almost.mateInOne, []);
});

test('a hanging piece is reported only when genuinely free to take', () => {
  // White queen undefended on d5; black pawn on e6 can take it, no recapture.
  const hanging = positionFacts('3k4/8/4p3/3Q4/8/8/8/3K4 b - - 0 1');
  assert.ok(hanging.freeCaptures.some(c => c.san === 'exd5'), JSON.stringify(hanging.freeCaptures));
  const free = hanging.freeCaptures.find(c => c.san === 'exd5');
  assert.equal(free.recapture, false);
  assert.equal(free.netGain, 9); // a queen, cleanly won

  // Same capture, but this time White's king defends d5: taking is a bad trade,
  // not "hanging".
  const defended = positionFacts('3k4/8/4p3/3Q4/3K4/8/8/8 b - - 0 1');
  const recapture = defended.captures.find(c => c.san === 'exd5');
  assert.equal(recapture.recapture, true);
  assert.equal(recapture.netGain, 9 - 1); // queen for a pawn net of the recapture
  assert.equal(defended.winningCaptures.some(c => c.san === 'exd5'), true);
  assert.equal(defended.freeCaptures.some(c => c.san === 'exd5'), false);
});

test('a purely even exchange is never announced as free or winning', () => {
  // Bishop takes the pinned knight; the rook recaptures. Material is level,
  // so the facts layer stays silent instead of inventing a claim.
  const pinned = positionFacts('3r1k2/3n4/8/1B6/8/8/8/4K3 w - - 0 1');
  const capture = pinned.captures.find(c => c.san === 'Bxd7');
  assert.equal(Boolean(capture), true, 'Bxd7 is legal');
  assert.equal(capture.recapture, true);
  assert.equal(capture.netGain, 0);
  assert.equal(pinned.winningCaptures.some(c => c.san === 'Bxd7'), false);
  assert.equal(pinned.freeCaptures.some(c => c.san === 'Bxd7'), false);
});

test('promotions and stalemate positions resolve to exact facts', () => {
  const promo = positionFacts('4k3/P7/8/8/8/8/8/4K3 w - - 0 1');
  assert.equal(promo.captures.length, 0); // quiet push, not a capture
  const legal = new Chess(promo.fen).moves();
  for (const san of ['a8=Q+', 'a8=R+', 'a8=N', 'a8=B']) assert.ok(legal.includes(san), san);
  assert.ok(promo.checkingMoves.some(m => m.san === 'a8=Q+'), 'promotion gives check');

  const stalemate = positionFacts('7k/5Q2/5K2/8/8/8/8/8 b - - 0 1');
  assert.equal(stalemate.stalemate, true);
  assert.equal(stalemate.mateInOne.length, 0);

  const insufficient = positionFacts('8/2k5/8/8/8/2K5/8/8 w - - 0 1');
  assert.ok(insufficient.insufficientMaterial);
});

test('teaching feedback speaks in facts and never grades moves', () => {
  const mate = teachingFeedback(positionFacts('4k3/8/4K3/8/8/8/8/7R w - - 0 1'));
  assert.match(mate.lines.join(' '), /mate in one/);
  assert.match(mate.prompt, /checkmate this move/);
  assert.deepEqual(mate.arrows, [{ type: 'warning', from: 'h1', to: 'h8' }]);

  const hanging = teachingFeedback(positionFacts('3k4/8/4p3/3Q4/8/8/8/3K4 b - - 0 1'));
  assert.match(hanging.lines.join(' '), /hanging/);
  assert.ok(!/blunder|bad|worst|mistake/i.test(hanging.lines.join(' ')));

  const stalemate = teachingFeedback(positionFacts('7k/5Q2/5K2/8/8/8/8/8 b - - 0 1'));
  assert.match(stalemate.headline, /Stalemate/);

  const badInput = teachingFeedback({ fen: '8/8 w - - 0 1', legal: false });
  assert.match(badInput.headline, /could not be analysed/);
});

test('engine suggestions are framed as one possible move, not the best', async () => {
  const facts = positionFacts(START);
  const analysis = {
    ok: true,
    lines: [{ rank: 1, pv: [{ uci: 'e2e4', san: 'e4' }, { uci: 'e7e5', san: 'e5' }, { uci: 'g1f3', san: 'Nf3' }] }]
  };
  const feedback = teachingFeedback(facts, analysis);
  assert.match(feedback.lines.join(' '), /one possible move is e4/i);
  assert.ok(!feedback.lines.join(' ').match(/best|blunder|winning/i), 'must not grade');
  assert.deepEqual(feedback.arrows, [{ type: 'info', from: 'e2', to: 'e4' }]);
});
