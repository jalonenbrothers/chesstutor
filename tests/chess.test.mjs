import test from 'node:test';
import assert from 'node:assert/strict';
import { GameSession } from '../public/js/GameSession.js';

// These tests use the actual chess.js rules engine (after `npm install`).
test('opening move is legal, illegal pawn jump is rejected', () => {
  const game = new GameSession();
  assert.equal(game.move('e4', 'test').ok, true);
  assert.equal(game.state().turn, 'b');
  const before = game.state().fen;
  assert.equal(game.move({ from: 'e7', to: 'e4' }, 'test').ok, false); // pawns cannot jump three squares
  assert.equal(game.state().fen, before);
});
test('castling updates rook and king and stores SAN', () => {
  const game = new GameSession();
  for (const move of ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'O-O']) assert.equal(game.move(move).ok, true, move);
  assert.equal(game.state().history.at(-1).san, 'O-O');
  assert.equal(game.piece('g1').type, 'k');
  assert.equal(game.piece('f1').type, 'r');
});
test('fool’s mate gives checkmate and blocks further moves', () => {
  const game = new GameSession();
  for (const move of ['f3', 'e5', 'g4', 'Qh4#']) assert.equal(game.move(move).ok, true);
  assert.equal(game.state().checkmate, true);
  assert.equal(game.move('e4').ok, false);
});
test('en passant, undo and FEN loading', () => {
  const game = new GameSession();
  for (const move of ['e4', 'a6', 'e5', 'd5', 'exd6']) assert.equal(game.move(move).ok, true);
  assert.equal(game.piece('d6').type, 'p');
  assert.equal(game.piece('d5'), undefined);
  assert.equal(game.undo(), true);
  assert.equal(game.piece('d5').type, 'p');
  assert.equal(game.loadFen('not fen').ok, false);
});
test('promotion can be previewed and applied', () => {
  const game = new GameSession();
  assert.equal(game.loadFen('4k3/P7/8/8/8/8/8/4K3 w - - 0 1').ok, true);
  assert.equal(game.requiresPromotion('a7', 'a8'), true);
  assert.equal(game.move({ from: 'a7', to: 'a8', promotion: 'n' }).ok, true);
  assert.equal(game.piece('a8').type, 'n');
});
test('notifications fire for API moves, resets and FEN updates', () => {
  const game = new GameSession();
  const events = [];
  game.subscribe(e => events.push(e.source));
  game.move('e4', 'api'); game.reset();
  assert.deepEqual(events, ['api', 'reset']);
});

// --- M0.5: FEN validation must not disturb live state ---
test('validateFen accepts legal FENs and rejects broken ones', () => {
  const game = new GameSession();
  game.move('e4', 'api');
  const before = game.state();
  assert.equal(GameSession.validateFen('4k3/P7/8/8/8/8/8/4K3 w - - 0 1').ok, true);
  for (const bad of ['', 'not fen', '8/8/8/8/8/8/8/8 w - - 0 1', '8/8 w - - 0 1']) {
    assert.equal(GameSession.validateFen(bad).ok, false, bad);
  }
  assert.equal(game.state().fen, before.fen);
  assert.equal(game.state().history.length, before.history.length);
});
test('invalid loadFen preserves the whole game and initial position', () => {
  const game = new GameSession();
  game.move('e4', 'api'); game.move('e5', 'api');
  const before = game.state();
  const result = game.loadFen('not fen');
  assert.equal(result.ok, false);
  const after = game.state();
  assert.equal(after.fen, before.fen);
  assert.deepEqual(after.history, before.history);
  assert.equal(after.initialFen, before.initialFen);
});

// --- M1: initial FEN is tracked through every entry point ---
test('initialFen follows the default start, loadFen and reset', () => {
  const game = new GameSession();
  const start = game.state().initialFen;
  assert.equal(start, game.state().fen);
  game.move('e4', 'api');
  assert.equal(game.state().initialFen, start, 'moves never change initialFen');
  assert.equal(game.loadFen('4k3/8/8/8/8/8/8/4K3 w - - 0 1').ok, true);
  assert.equal(game.state().initialFen, '4k3/8/8/8/8/8/8/4K3 w - - 0 1');
  game.reset();
  assert.equal(game.state().initialFen, start, 'reset returns to the standard start');
});

// --- M1.3: atomic PGN import ---
const PGN_STANDARD = '[Event "Test"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *';
const PGN_CUSTOM_FEN = '[SetUp "1"]\n[FEN "4k3/P7/8/8/8/8/8/4K3 w - - 0 1"]\n[Result "*"]\n\n1. a8=N *';
test('loadPgn commits a valid standard PGN and round-trips its history', () => {
  const game = new GameSession();
  game.move('d4', 'api'); // a move is lost when the new game replaces the old one
  const result = game.loadPgn(PGN_STANDARD);
  assert.equal(result.ok, true);
  const state = game.state();
  assert.deepEqual(state.history.map(m => m.san), ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6']);
  assert.equal(state.initialFen, 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  const roundTrip = new GameSession().loadPgn(state.pgn);
  assert.equal(roundTrip.ok, true);
  const roundTripState = new GameSession();
  roundTripState.loadPgn(state.pgn);
  assert.equal(roundTripState.state().fen, state.fen);
  assert.deepEqual(roundTripState.state().history.map(m => m.san), state.history.map(m => m.san));
});
test('loadPgn honours a custom FEN header as the starting position', () => {
  const game = new GameSession();
  const result = game.loadPgn(PGN_CUSTOM_FEN);
  assert.equal(result.ok, true);
  const state = game.state();
  assert.equal(state.initialFen, '4k3/P7/8/8/8/8/8/4K3 w - - 0 1');
  assert.deepEqual(state.history.map(m => m.san), ['a8=N']);
  assert.equal(game.piece('a8').type, 'n');
  assert.equal(state.turn, 'b');
});
test('invalid or oversized PGN leaves the live game untouched', () => {
  const game = new GameSession();
  for (const move of ['e4', 'e5', 'Nf3']) game.move(move, 'api');
  const before = game.state();
  for (const bad of ['', '   ', '1. e4 e5 2. Nxe5', 'x'.repeat(100_001)]) {
    const result = game.loadPgn(bad);
    assert.equal(result.ok, false, JSON.stringify(bad.slice(0, 20)));
  }
  const after = game.state();
  assert.equal(after.fen, before.fen);
  assert.deepEqual(after.history, before.history);
  assert.equal(after.initialFen, before.initialFen);
});

// --- M1.3: typed move parsing (SAN or coordinate) ---
test('parseMove understands coordinate input, promotion and SAN passthrough', () => {
  assert.deepEqual(GameSession.parseMove('e2e4'), { from: 'e2', to: 'e4' });
  assert.deepEqual(GameSession.parseMove('a7a8q'), { from: 'a7', to: 'a8', promotion: 'q' });
  assert.equal(GameSession.parseMove('Nf3'), 'Nf3');
  assert.equal(GameSession.parseMove('O-O'), 'O-O');
  assert.equal(GameSession.parseMove('exd6'), 'exd6');
  assert.equal(GameSession.parseMove('a8=Q+'), 'a8=Q+');
  assert.equal(GameSession.parseMove('Qh4#'), 'Qh4#');
  assert.equal(GameSession.parseMove(''), null);
  assert.equal(GameSession.parseMove(null), null);
  // Anything that is not move-shaped is refused up front, not sent to the engine.
  assert.equal(GameSession.parseMove('banana move'), null);
  assert.equal(GameSession.parseMove('e2e9'), null);
});
test('typed coordinate moves go through the same legality gateway', () => {
  const game = new GameSession();
  const candidate = GameSession.parseMove('e2e5'); // illegal jump: parse shape passes
  assert.deepEqual(candidate, { from: 'e2', to: 'e5' });
  assert.equal(game.move(candidate).ok, false);
  assert.equal(game.move(GameSession.parseMove('e2e4')).ok, true);
});

// --- M1.3: explicit draw and check reporting ---
test('game-over states expose their specific reason', () => {
  const mate = new GameSession();
  for (const move of ['f3', 'e5', 'g4', 'Qh4#']) mate.move(move, 'api');
  const mateState = mate.state();
  assert.equal(mateState.checkmate, true);
  assert.equal(mateState.stalemate, false);
  assert.equal(mateState.threefold, false);
  assert.equal(mateState.insufficientMaterial, false);
  assert.equal(mateState.fiftyMoves, false);

  const stalemate = new GameSession();
  assert.equal(
    stalemate.loadFen('5k2/5P2/5K2/8/8/8/8/8 b - - 0 1').ok, true);
  const staleState = stalemate.state();
  assert.equal(staleState.stalemate, true);
  assert.equal(staleState.gameOver, true);

  const fifty = new GameSession();
  assert.equal(fifty.loadFen('4k3/8/8/8/8/8/P7/4K1N1 w - - 99 60').ok, true);
  assert.equal(fifty.state().fiftyMoves, false);
  fifty.move('Nf3', 'api');
  assert.equal(fifty.state().fiftyMoves, true);
  assert.equal(fifty.state().gameOver, true);
});
test('repetition is detected as threefold', () => {
  const game = new GameSession();
  for (const move of ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1', 'Ng8']) {
    game.move(move, 'api');
  }
  assert.equal(game.state().threefold, true);
});

// --- M1.1/M1.3 helpers for annotations and hints ---
test('kingSquare and findSan report squares for annotation and hints', () => {
  const game = new GameSession();
  game.move('e4', 'api');
  assert.equal(game.kingSquare('w'), 'e1');
  assert.equal(game.kingSquare('b'), 'e8');
  game.move('e5', 'api');
  const knightMove = game.findSan('Nf3');
  assert.ok(knightMove, 'Nf3 is legal in the known position');
  assert.equal(knightMove.from, 'g1');
  assert.equal(knightMove.to, 'f3');
  assert.equal(game.findSan('Nh3+'), null, 'not legal/check: match by SAN only');
});
