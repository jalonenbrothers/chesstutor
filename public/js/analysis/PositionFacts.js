import { Chess } from 'chess.js';

const PIECE_VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

/**
 * Deterministic, exactly-scoped chess facts for teaching. Every claim this
 * module reports is verifiable from the position itself (replayed on
 * chess.js) — nothing here proves a capture is "free", a move is good, or an
 * exchange wins material. The vocabulary is deliberately precise:
 *
 *   - mateInOne: legal moves whose result is checkmate (exact enumeration).
 *   - captures: every legal capture, each annotated with
 *     immediateRecaptureOnTarget — whether the opponent has any *legal*
 *     immediate capture onto the destination square. Captures by pinned
 *     would-be recapturers correctly show as unanswered (pin respected).
 *   - exchangeEstimate: a clearly-labelled single-exchange material estimate;
 *     a heuristic, not a verified tactical claim.
 *   - checkingMoves: legal moves that give check (exact).
 *   - position state flags: check / checkmate / stalemate / draw.
 *
 * No field asserts anything about the merits of a move.
 */
export function positionFacts(fen) {
  let game;
  try {
    game = new Chess(fen);
  } catch {
    return { fen, legal: false };
  }
  const captures = [];
  const checkingMoves = [];
  const mates = [];
  for (const move of game.moves({ verbose: true })) {
    const probe = new Chess(fen);
    const played = probe.move({ from: move.from, to: move.to, promotion: move.promotion });
    if (!played) continue;
    if (probe.isCheckmate()) {
      mates.push(sanRecord(played, probe));
      continue; // a mate ends the game; not a mere capture/check entry
    }
    if (played.captured) captures.push(captureRecord(played, probe));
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
    insufficientMaterial: (game.isInsufficientMaterials?.() ?? game.isInsufficientMaterial()),
    mateInOne: mates,
    captures,
    // captures the opponent cannot legally answer on that square right now;
    // this says NOTHING about deeper tactics or safety elsewhere.
    unansweredCaptures: captures.filter(record => !record.immediateRecaptureOnTarget),
    checkingMoves
  };
}

function sanRecord(move, probe) {
  return { san: move.san, from: move.from, to: move.to, checkmate: probe.isCheckmate(), check: probe.isCheck() };
}

function captureRecord(move, probe) {
  // Does the opponent have any LEGAL immediate capture onto the destination?
  // Pinned recapturers drop out of chess.js's move list automatically, so a
  // pinned piece cannot create a false 'unanswered' result.
  const immediateRecaptureOnTarget = probe.moves({ verbose: true })
    .some(reply => reply.to === move.to && reply.captured);
  const gained = PIECE_VALUE[move.captured] ?? 0;
  const risked = PIECE_VALUE[move.promotion ?? move.piece] ?? 0;
  return {
    san: move.san,
    from: move.from,
    to: move.to,
    captured: move.captured,
    piece: move.piece,
    immediateRecaptureOnTarget,
    // Heuristic single-exchange material estimate; never a verified claim.
    exchangeEstimate: { gained, risked, net: immediateRecaptureOnTarget ? gained - risked : gained }
  };
}
