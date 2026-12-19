import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { AnalysisService } from '../public/js/analysis/AnalysisService.js';

/** Scripted engine client: returns fixed results, records calls. */
function scriptedClient(rawByFen) {
  const calls = [];
  return {
    calls,
    dispose() { this.disposed = true; },
    async analyze(fen, opts) {
      calls.push({ fen, ...opts });
      const scripted = rawByFen(fen, opts);
      return typeof scripted === 'function' ? await scripted() : scripted;
    }
  };
}

const WHITE_TO_MOVE = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
// chess.js 1.4 uses the modern en-passant convention: after 1.e4 e5 there is
// no legal ep capture, so fixture FENs keep the field empty.
const BLACK_TO_MOVE = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1';

const raw = (fen, lines, bestmove) => ({
  fen, engineVersion: 'Stockfish 19 lite', elapsedMs: 12, bestmove, lines
});

test('engine lines are validated against chess.js and normalised to White perspective', async () => {
  const client = scriptedClient(() => raw(WHITE_TO_MOVE, [
    { rank: 1, score: { type: 'cp', value: 30 }, pv: ['e2e4', 'e7e5', 'g1f3'], depth: 12 },
    { rank: 2, score: { type: 'mate', value: 0 }, pv: ['d2d4'], depth: 10 }
  ], 'e2e4'));
  const service = new AnalysisService({ client });
  const result = await service.analysePosition(WHITE_TO_MOVE);
  assert.equal(result.ok, true);
  assert.equal(result.turn, 'w');
  assert.equal(result.lines[0].scoreWhite.value, 30);
  assert.deepEqual(result.lines[0].pv.map(step => step.san), ['e4', 'e5', 'Nf3']);
  assert.equal(result.best.san, 'e4');
  assert.equal(result.best.checkmate, false);
  assert.equal(result.depth, 12);
  assert.equal(client.calls[0].movetimeMs, 250);
  assert.equal(client.calls[0].multipv, 3);
});

test('score perspective flips consistently for Black-to-move positions', async () => {
  const client = scriptedClient(() => raw(BLACK_TO_MOVE, [
    { rank: 1, score: { type: 'cp', value: 30 }, pv: ['g8f6'], depth: 8 },
    { rank: 2, score: { type: 'mate', value: 2 }, pv: ['b8c6'], depth: 8 }
  ], 'g8f6'));
  const service = new AnalysisService({ client });
  const result = await service.analysePosition(BLACK_TO_MOVE);
  // mover-perspective +30 for Black = -30 centipawns for White
  assert.equal(result.lines[0].scoreWhite.value, -30);
  assert.equal(result.lines[0].scoreMover.value, 30);
  // "Black mates in 2" is mate-in-minus-2 in White's column
  assert.deepEqual(result.lines[1].scoreWhite, { type: 'mate', value: -2 });
  assert.equal(result.best.san, 'Nf6');
});

test('illegal bestmove and illegal pv heads are dropped, not shown', async () => {
  const client = scriptedClient(() => raw(WHITE_TO_MOVE, [
    { rank: 1, score: { type: 'cp', value: 10 }, pv: ['e2e5', 'e7e5'], depth: 5 }, // illegal head
    { rank: 2, score: { type: 'cp', value: 5 }, pv: ['g1f3', 'e7e5', 'd2d2', 'b8c6'], depth: 5 }
  ], 'e2h4')); // knight cannot jump there
  const service = new AnalysisService({ client });
  const result = await service.analysePosition(WHITE_TO_MOVE);
  assert.equal(result.best, null); // illegal engine suggestion never reaches the UI
  // line 1 dropped entirely; line 2 kept with the verified 2-ply prefix
  assert.equal(result.lines.length, 1);
  assert.equal(result.lines[0].rank, 2);
  assert.equal(result.lines[0].pvVerified, 2);
  assert.equal(result.lines[0].pvWasTruncated, true); // the illegal d2d2 cut the pv short
  assert.deepEqual(result.lines[0].pv.map(s => s.san), ['Nf3', 'e5']);
});

test('promotion bestmoves keep their promotion and verify against chess.js', async () => {
  const PROMO = '4k3/P7/8/8/8/8/8/4K3 w - - 0 1';
  const client = scriptedClient(() => raw(PROMO, [
    { rank: 1, score: { type: 'cp', value: 900 }, pv: ['a7a8q'], depth: 6 }
  ], 'a7a8q'));
  const service = new AnalysisService({ client });
  const result = await service.analysePosition(PROMO);
  assert.equal(result.best.san, 'a8=Q+'); // the new queen gives check along the 8th rank
  assert.equal(result.best.uci, 'a7a8q');
});

test('search bounds and missing scores are recorded, never guessed', async () => {
  const client = scriptedClient(() => raw(WHITE_TO_MOVE, [
    { rank: 1, score: { type: 'cp', value: 20, lowerbound: true }, pv: ['e2e4'], depth: 4 },
    { rank: 2, score: null, pv: ['d2d4'], depth: 4 }
  ], 'd2d4'));
  const service = new AnalysisService({ client });
  const result = await service.analysePosition(WHITE_TO_MOVE);
  assert.equal(result.lines[0].bounded, true);
  assert.equal(result.lines[0].scoreWhite.lowerbound, true);
  assert.equal(result.lines[1].scoreWhite, null); // no score known: no score shown
});

test('invalid FENs fail closed before the engine is started', async () => {
  let engineCalled = false;
  const client = scriptedClient(() => { engineCalled = true; return {}; });
  const service = new AnalysisService({ client });
  const bad = await service.analysePosition('8/8 w - - 0 1');
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'not-a-position');
  assert.equal(engineCalled, false);
});

test('a reply bound to a different position is rejected before verification', async () => {
  // The mock echoes back a corrupted FEN: the service must refuse it outright
  // instead of verifying moves against a position nobody asked about.
  const client = scriptedClient(fen => raw(fen.length > 5 ? fen.toUpperCase() : fen, [], null));
  const service = new AnalysisService({ client });
  const result = await service.analysePosition(WHITE_TO_MOVE);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'engine-position-mismatch');
});

test('service delegates disposal and propagates client errors', async () => {
  const client = {
    disposed: false,
    dispose() { this.disposed = true; },
    async analyze() { throw new Error('engine crashed'); }
  };
  const service = new AnalysisService({ client });
  await assert.rejects(() => service.analysePosition(WHITE_TO_MOVE), /engine crashed/);
  service.dispose();
  assert.equal(client.disposed, true);
});

test('mate-in-one is recognised exactly from the verified pv', async () => {
  const MATE_IN_ONE = '4k3/8/4K3/8/8/8/8/7R w - - 0 1'; // Rh8#
  const client = scriptedClient(() => raw(MATE_IN_ONE, [
    { rank: 1, score: { type: 'mate', value: 1 }, pv: ['h1h8'], depth: 8 }
  ], 'h1h8'));
  const service = new AnalysisService({ client });
  const result = await service.analysePosition(MATE_IN_ONE);
  assert.equal(result.best.san, 'Rh8#');
  assert.equal(result.best.checkmate, true);
});
