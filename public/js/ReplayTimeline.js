import { Chess } from 'chess.js';

/**
 * Immutable board positions for replaying SAN / verbose moves.
 * Construct from a GameSession's initialFen plus its complete history.
 * Never mutate the live GameSession to navigate history.
 */
export class ReplayTimeline {
  #fens;
  #moves;       // per-ply committed move {from, to} or null for ply 0
  #checks;      // per-ply boolean: side to move is in check
  #checkedKings; // per-ply square of the checked king or null

  constructor(initialFen, history = []) {
    if (typeof initialFen !== 'string' || !Array.isArray(history)) {
      throw new TypeError('Expected initial FEN and move history array.');
    }
    const replay = new Chess(initialFen);
    this.#fens = [replay.fen()];
    this.#moves = [null];
    this.#checks = [replay.isCheck()];
    this.#checkedKings = [this.#kingSquareOf(replay, replay.turn())];

    for (const [index, move] of history.entries()) {
      const candidate = typeof move === 'string'
        ? move
        : { from: move.from, to: move.to, ...(move.promotion ? { promotion: move.promotion } : {}) };
      let committed;
      try {
        committed = replay.move(candidate);
        if (!committed) throw new Error('Move not accepted.');
      } catch {
        throw new Error(`Invalid move at ply ${index + 1} in replay history.`);
      }
      this.#fens.push(replay.fen());
      this.#moves.push({ from: committed.from, to: committed.to });
      this.#checks.push(replay.isCheck());
      this.#checkedKings.push(replay.isCheck() ? this.#kingSquareOf(replay, replay.turn()) : null);
    }
    Object.freeze(this.#fens);
    Object.freeze(this.#moves);
    Object.freeze(this.#checks);
    Object.freeze(this.#checkedKings);
  }

  get total() { return this.#fens.length - 1; }

  fenAt(ply) {
    this.#assertPly(ply);
    return this.#fens[ply];
  }

  /** {from, to} of the move that produced this frame; null for the initial frame. */
  moveAt(ply) {
    this.#assertPly(ply);
    return this.#moves[ply];
  }

  /** Whether the side to move in this frame is in check. */
  checkAt(ply) {
    this.#assertPly(ply);
    return this.#checks[ply];
  }

  /** Square of the checked king in this frame; null when there is no check. */
  checkedKingAt(ply) {
    this.#assertPly(ply);
    return this.#checkedKings[ply];
  }

  #assertPly(ply) {
    if (!Number.isInteger(ply) || ply < 0 || ply > this.total) {
      throw new RangeError('Replay ply is out of range.');
    }
  }

  #kingSquareOf(game, color) {
    if (!game.isCheck()) return null;
    const king = game.get(color === 'w' ? 'e1' : 'e8'); // fast path for the common royal pair
    if (king && king.type === 'k' && king.color === color) return color === 'w' ? 'e1' : 'e8';
    for (let file = 0; file < 8; file += 1) {
      for (let rank = 1; rank <= 8; rank += 1) {
        const square = `${String.fromCharCode(97 + file)}${rank}`;
        const piece = game.get(square);
        if (piece && piece.type === 'k' && piece.color === color) return square;
      }
    }
    return null;
  }
}
