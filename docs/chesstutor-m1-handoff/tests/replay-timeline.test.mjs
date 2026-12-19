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
