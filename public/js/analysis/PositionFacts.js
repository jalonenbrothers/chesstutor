import { Chess } from 'chess.js';

const PIECE_VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

/**
 * Deterministic, verifiable chess facts for teaching — never evaluation
 * heuristics. Every claim this module reports is exact for the given FEN
 * (computed by replaying candidate lines on chess.js) or absent:
 *
 *   - mate in one: enumerated legal moves whose result is checkmate;
 *   - free captures: legal captures after which the opponent has no
 *     recapture onto the destination square (the "piece left hanging");
 *   - captures that win material net of the cheapest recapture;
 *   - checking moves: exact list of legal moves that give check;
 *   - position state: check / checkmate / stalemate / draw flags.
 *
 * Nothing here says "best move" or grades anything.
 */
export function positionFacts(fen) {
  let game;
  try {
    game = new Chess(fen);
  } catch {
    return { fen, legal: false };
  }
  const legalCaptures = [];
  const checkingMoves = [];
  const mates = [];
  for (const move of game.moves({ verbose: true })) {
    const probe = new Chess(fen);
    const played = probe.move({ from: move.from, to: move.to, promotion: move.promotion });
    if (!played) continue;
    if (probe.isCheckmate()) mates.push(sanRecord(played, probe));
    if (played.captured) legalCaptures.push(captureRecord(played, probe));
    else if (probe.isCheck()) checkingMoves.push(sanRecord(played, probe));
  }
  return {
    fen,
    legal: true,
    turn: game.turn(),
    inCheck: game.isCheck(),
    checkmate: game.isCheckmate(),
    stalemate: game.isStalemate(),
    draw: game.isDraw(),
    insufficientMaterial: game.isInsufficientMaterials?.() ?? game.isInsufficientMaterial(),
    mateInOne: mates,
    freeCaptures: legalCaptures.filter(record => !record.recapture),
    winningCaptures: legalCaptures.filter(record => record.recapture && record.netGain > 0),
    captures: legalCaptures,
    checkingMoves
  };
}

function sanRecord(move, probe) {
  return { san: move.san, from: move.from, to: move.to, checkmate: probe.isCheckmate(), check: probe.isCheck() };
}

function captureRecord(move, probe) {
  // After this capture, can the opponent take back on the same square? If yes,
  // the honest worst-case is that we trade our moved piece for what we took.
  const recapture = probe.moves({ verbose: true }).some(reply => reply.to === move.to && reply.captured);
  const gained = PIECE_VALUE[move.captured] ?? 0;
  const risked = PIECE_VALUE[move.promotion ?? move.piece] ?? 0;
  return {
    san: move.san,
    from: move.from,
    to: move.to,
    captured: move.captured,
    piece: move.piece,
    recapture,
    netGain: recapture ? gained - risked : gained
  };
}
