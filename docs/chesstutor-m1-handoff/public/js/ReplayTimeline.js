import { Chess } from 'chess.js';

/**
 * Immutable board positions for replaying SAN / verbose moves.
 * Construct from a GameSession's initialFen plus its complete history.
 * Never mutate the live GameSession to navigate history.
 */
export class ReplayTimeline {
  #fens;

  constructor(initialFen, history = []) {
    if (typeof initialFen !== 'string' || !Array.isArray(history)) {
      throw new TypeError('Expected initial FEN and move history array.');
    }
    const replay = new Chess(initialFen);
    this.#fens = [replay.fen()];

    for (const [index, move] of history.entries()) {
      const candidate = typeof move === 'string'
        ? move
        : { from: move.from, to: move.to, ...(move.promotion ? { promotion: move.promotion } : {}) };
      try {
        if (!replay.move(candidate)) throw new Error('Move not accepted.');
      } catch {
        throw new Error(`Invalid move at ply ${index + 1} in replay history.`);
      }
      this.#fens.push(replay.fen());
    }
    Object.freeze(this.#fens);
  }

  get total() { return this.#fens.length - 1; }

  fenAt(ply) {
    if (!Number.isInteger(ply) || ply < 0 || ply > this.total) {
      throw new RangeError('Replay ply is out of range.');
    }
    return this.#fens[ply];
  }
}
