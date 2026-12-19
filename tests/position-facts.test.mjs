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
});

test('captures are annotated with exact immediate-recapture information only', () => {
  // White queen undefended on d5; black pawn e6 can take it, nothing recaptures.
  const unanswered = positionFacts('3k4/8/4p3/3Q4/8/8/8/3K4 b - - 0 1');
  const capture = unanswered.captures.find(c => c.san === 'exd5');
  assert.ok(capture, 'exd5 must be recognised as a legal capture');
  assert.equal(capture.immediateRecaptureOnTarget, false);
  assert.deepEqual(capture.exchangeEstimate, { gained: 9, risked: 1, net: 9 });
  assert.ok(unanswered.unansweredCaptures.some(c => c.san === 'exd5'));

  // Same capture, but White's king defends d5: an immediate recapture exists.
  const defended = positionFacts('3k4/8/4p3/3Q4/3K4/8/8/8 b - - 0 1');
  const answered = defended.captures.find(c => c.san === 'exd5');
  assert.equal(answered.immediateRecaptureOnTarget, true);
  assert.deepEqual(answered.exchangeEstimate, { gained: 9, risked: 1, net: 8 });
  // a defended target never counts as 'unanswered'
  assert.equal(defended.unansweredCaptures.some(c => c.san === 'exd5'), false);
});

test('a pinned recapturer cannot create a false "unanswered" gap, and a pinned defender stays answered', () => {
  // (a) The would-be recapturer is pinned: Bxe7 removes the rook; black king
  // cannot recapture because the e1 rook pins the e-file, and Rxe7+ has no
  // legal answer either (bishop h4 covers the recapture square). Naive
  // attack-membership would wrongly count a "defended" rook.
  const pinnedDefender = positionFacts('4k3/4r3/8/8/7B/8/8/4RK2 w - - 0 1');
  assert.ok(pinnedDefender.captures.some(c => c.san === 'Bxe7'));
  assert.equal(pinnedDefender.captures.find(c => c.san === 'Bxe7').immediateRecaptureOnTarget, false);
  assert.ok(pinnedDefender.unansweredCaptures.some(c => c.san === 'Bxe7'));

  // (b) Symmetric control: with no pin at all (rook e7 recapturing Bxe7
  // becomes legal), the same shape counts as answered.
  const plainDEF = positionFacts('4k3/4r3/8/8/7B/8/8/5K2 w - - 0 1');
  const recapture = new Chess(plainDEF.fen);
  recapture.move('Bxe7');
  assert.ok(recapture.moves({ verbose: true }).some(m => m.to === 'e7' && m.captured),
    'sanity: without the pin the king recaptures');
  assert.equal(plainDEF.captures.find(c => c.san === 'Bxe7').immediateRecaptureOnTarget, true);
  assert.equal(plainDEF.unansweredCaptures.some(c => c.san === 'Bxe7'), false);
});

test('promotions and stalemate positions resolve to exact facts', () => {
  const promo = positionFacts('4k3/P7/8/8/8/8/8/4K3 w - - 0 1');
  assert.equal(promo.captures.length, 0); // a quiet promotion push, not a capture
  const legal = new Chess(promo.fen).moves();
  for (const san of ['a8=Q+', 'a8=R+', 'a8=N', 'a8=B']) assert.ok(legal.includes(san), san);
  assert.ok(promo.checkingMoves.some(m => m.san === 'a8=Q+'), 'promotion gives check');

  const stalemate = positionFacts('7k/5Q2/5K2/8/8/8/8/8 b - - 0 1');
  assert.equal(stalemate.stalemate, true);
  assert.equal(stalemate.mateInOne.length, 0);

  const insufficient = positionFacts('8/2k5/8/8/8/2K5/8/8 w - - 0 1');
  assert.ok(insufficient.insufficientMaterial);
});

test('teaching feedback never claims free pieces, wins or best moves', () => {
  const hanging = teachingFeedback(positionFacts('3k4/8/4p3/3Q4/8/8/8/3K4 b - - 0 1'));
  const full = [hanging.headline, ...hanging.lines, hanging.prompt ?? ''].join(' ');
  assert.match(full, /no legal immediate capture/);
  for (const forbidden of ['for free', 'wins material', 'free capture', 'best move', 'blunder', 'hanging']) {
    assert.ok(!full.toLowerCase().includes(forbidden), `forbidden phrasing: ${forbidden}`);
  }
  // colour-neutral prompt wording
  assert.match(hanging.prompt, /threats in the position/);
  assert.ok(!hanging.prompt.toLowerCase().includes('black'), 'prompt must be colour-neutral');
  assert.deepEqual(hanging.arrows, [{ type: 'danger', from: 'e6', to: 'd5' }]);

  const mate = teachingFeedback(positionFacts('4k3/8/4K3/8/8/8/8/7R w - - 0 1'));
  assert.match(mate.lines.join(' '), /mate in one/);

  const stalemate = teachingFeedback(positionFacts('7k/5Q2/5K2/8/8/8/8/8 b - - 0 1'));
  assert.match(stalemate.headline, /Stalemate/);

  const badInput = teachingFeedback({ fen: '8/8 w - - 0 1', legal: false });
  assert.match(badInput.headline, /could not be analysed/);
});

test('even-material exchanges produce no tactical claim at all', () => {
  // Bxd7 meets Rxd8-recapture... rather: bishop takes the pinned knight; the
  // rook recaptures and the material is level. No 'danger'/claim may appear.
  const feedback = teachingFeedback(positionFacts('3r1k2/3n4/8/1B6/8/8/8/4K3 w - - 0 1'));
  const full = feedback.lines.join(' ');
  assert.ok(!/wins|for free|hanging/i.test(full), 'even exchanges must stay silent');
  assert.ok(feedback.arrows.length === 0);
  // quiet fallback wording remains supportive, never a grade
  assert.match(full, /quiet position|possible move|centre/i);
});
