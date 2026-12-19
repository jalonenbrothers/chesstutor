import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { ReplayTimeline } from '../public/js/ReplayTimeline.js';

test('replaying history never mutates the live game', () => {
  const live = new Chess();
  const start = live.fen();
  for (const san of ['e4', 'e5', 'Nf3', 'Nc6']) live.move(san);
  const fenAfterFour = live.fen();
  const timeline = new ReplayTimeline(start, live.history({ verbose: true }));
  assert.equal(timeline.total, 4);
  assert.equal(timeline.fenAt(0), start);
  assert.equal(timeline.fenAt(4), fenAfterFour);
  assert.equal(live.fen(), fenAfterFour);
});

test('works from a custom FEN, including promotion', () => {
  const live = new Chess('4k3/P7/8/8/8/8/8/4K3 w - - 0 1');
  const start = live.fen();
  live.move({ from: 'a7', to: 'a8', promotion: 'n' });
  const timeline = new ReplayTimeline(start, live.history({ verbose: true }));
  assert.equal(timeline.total, 1);
  assert.equal(timeline.fenAt(1), live.fen());
});

test('corrupt moves and invalid plies fail rather than silently diverging', () => {
  const game = new Chess();
  assert.throws(() => new ReplayTimeline(game.fen(), ['e4', 'e4']), /Invalid move at ply 2/);
  assert.throws(() => new ReplayTimeline(game.fen(), []).fenAt(1), RangeError);
});

test('frames expose their move and check state for annotations', () => {
  const live = new Chess();
  const start = live.fen();
  for (const san of ['e4', 'e5', 'Nf3', 'Nc6']) live.move(san);
  live.move('Bb5');
  const timeline = new ReplayTimeline(start, live.history({ verbose: true }));
  assert.equal(timeline.total, 5);
  assert.deepEqual(timeline.moveAt(1), { from: 'e2', to: 'e4' });
  assert.deepEqual(timeline.moveAt(4), { from: 'b8', to: 'c6' });
  assert.equal(timeline.moveAt(0), null);
  assert.equal(timeline.checkAt(0), false);
  assert.equal(timeline.checkedKingAt(0), null);
  for (let ply = 0; ply <= timeline.total; ply += 1) {
    assert.equal(typeof timeline.checkAt(ply), 'boolean');
    assert.ok(timeline.checkedKingAt(ply) === null || typeof timeline.checkedKingAt(ply) === 'string');
  }
});

test('a check frame reports the checked king square', () => {
  const checkingFen = '4k3/8/8/8/8/8/5Q2/4K3 w - - 0 1';
  const checked = new Chess(checkingFen);
  checked.move('Qf7'); // queen arrives adjacent to the black king: check
  const timeline = new ReplayTimeline(checkingFen, checked.history({ verbose: true }));
  assert.equal(timeline.total, 1);
  assert.equal(timeline.checkAt(0), false);
  assert.equal(timeline.checkAt(1), true);
  assert.equal(timeline.checkedKingAt(1), 'e8');
});
