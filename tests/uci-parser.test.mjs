import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInfo, parseBestmove } from '../public/js/analysis/UciParser.js';

test('parses a full multipv info line with centipawns and pv', () => {
  const line = 'info depth 14 seldepth 16 multipv 1 score cp 34 nodes 4200 nps 21000 time 200 pv e2e4 e7e5 g1f3 b8c6';
  assert.deepEqual(parseInfo(line), {
    depth: 14, seldepth: 16, multipv: 1, nodes: 4200, nps: 21000, timeMs: 200,
    score: { type: 'cp', value: 34 },
    pv: ['e2e4', 'e7e5', 'g1f3', 'b8c6']
  });
});

test('parses mate scores and search bounds separately from centipawns', () => {
  const mate = parseInfo('info depth 10 multipv 1 score mate 3 nodes 99 pv h1h8');
  assert.deepEqual(mate.score, { type: 'mate', value: 3 });
  const bounded = parseInfo('info depth 9 multipv 2 score cp -12 lowerbound nodes 99 pv d2d4');
  assert.deepEqual(bounded.score, { type: 'cp', value: -12, lowerbound: true });
  const upper = parseInfo('info depth 9 multipv 2 score cp 40 upperbound pv a7a8q');
  assert.deepEqual(upper, {
    depth: 9, multipv: 2, score: { type: 'cp', value: 40, upperbound: true },
    pv: ['a7a8q']
  });
});

test('promotion and castling pv moves survive parsing', () => {
  assert.deepEqual(parseInfo('info depth 8 multipv 1 score cp 5 pv e7e8q').pv, ['e7e8q']);
  assert.deepEqual(parseInfo('info depth 8 multipv 1 score cp 5 pv e7e8q d8d8 pv bogusmove').pv, ['e7e8q', 'd8d8']);
});

test('non-evaluation info chatter is ignored', () => {
  assert.equal(parseInfo('info string NNUE evaluation using nn-baaa.nnue'), null);
  assert.equal(parseInfo('info depth 12 nodes 5'), null); // no pv, no score
  assert.equal(parseInfo('uciok'), null);
  assert.equal(parseInfo(null), null);
  assert.equal(parseInfo([`info depth 3 score cp 10 pv e2e4`]), null); // not a string
});

test('bestmove lines parse with and without ponder', () => {
  assert.deepEqual(parseBestmove('bestmove e2e4 ponder e7e5'), { bestmove: 'e2e4', ponder: 'e7e5' });
  assert.deepEqual(parseBestmove('bestmove a7a8q'), { bestmove: 'a7a8q', ponder: null });
  assert.deepEqual(parseBestmove('bestmove (none)'), { bestmove: null, ponder: null });
  assert.deepEqual(parseBestmove('bestmove'), { bestmove: null, ponder: null }); // degrades safely
  assert.equal(parseBestmove('info depth 5'), null);
  assert.equal(parseBestmove(42), null);
});
