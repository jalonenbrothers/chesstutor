import { Chess } from 'chess.js';

const STANDARD_START = new Chess().fen();
const PGN_LIMIT = 100_000;

/** Single source of truth for legal game state. Never let a view mutate this directly. */
export class GameSession {
  #game = new Chess();
  #initialFen = STANDARD_START;
  #listeners = new Set();

  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #notify(source, move = null) {
    const snapshot = this.state();
    for (const listener of this.#listeners) listener({ source, move, snapshot });
  }

  state() {
    return {
      fen: this.#game.fen(),
      pgn: this.#game.pgn(),
      turn: this.#game.turn(),
      initialFen: this.#initialFen,
      history: this.#game.history({ verbose: true }).map(m => ({
        from: m.from, to: m.to, san: m.san, color: m.color,
        piece: m.piece, captured: m.captured ?? null, promotion: m.promotion ?? null
      })),
      gameOver: this.#game.isGameOver(),
      check: this.#game.isCheck(),
      checkmate: this.#game.isCheckmate(),
      stalemate: this.#game.isStalemate(),
      draw: this.#game.isDraw(),
      threefold: this.#game.isThreefoldRepetition(),
      insufficientMaterial: this.#game.isInsufficientMaterial(),
      fiftyMoves: this.#game.isDrawByFiftyMoves()
    };
  }

  piece(square) { return this.#game.get(square); }
  legalMoves(square) { return this.#game.moves({ square, verbose: true }); }

  /** Square of the king for annotation/labels; null when absent (illegal FEN states). */
  kingSquare(color) {
    for (let file = 0; file < 8; file += 1) {
      for (let rank = 1; rank <= 8; rank += 1) {
        const square = `${String.fromCharCode(97 + file)}${rank}`;
        const piece = this.#game.get(square);
        if (piece && piece.type === 'k' && piece.color === color) return square;
      }
    }
    return null;
  }

  /** Resolve a SAN against the current position; null when it is not legal now. */
  findSan(san) {
    if (typeof san !== 'string' || !san.trim()) return null;
    return this.#game.moves({ verbose: true }).find(m => m.san === san.trim()) ?? null;
  }

  preview({ from, to, promotion } = {}) {
    if (!from || !to) return null;
    const moves = this.legalMoves(from).filter(m => m.to === to);
    return moves.find(m => m.promotion === promotion)
      ?? (promotion ? null : moves.find(m => !m.promotion))
      ?? null;
  }

  requiresPromotion(from, to) {
    return this.legalMoves(from).some(m => m.to === to && !!m.promotion);
  }

  /** Validate without touching this session; used before destructive mode switches. */
  static validateFen(fen) {
    if (typeof fen !== 'string' || !fen.trim()) return { ok: false, error: 'Invalid FEN.' };
    try {
      new Chess(fen.trim());
      return { ok: true };
    } catch {
      return { ok: false, error: 'Invalid FEN.' };
    }
  }

  /** Accepts SAN ('e4', 'Nf3') or { from:'e2', to:'e4', promotion?:'q' }. */
  move(candidate, source = 'api') {
    if (this.#game.isGameOver()) return { ok: false, error: 'Game is over.' };
    let move;
    try { move = this.#game.move(candidate); }
    catch { return { ok: false, error: 'Illegal move.' }; }
    if (!move) return { ok: false, error: 'Illegal move.' };
    this.#notify(source, move);
    return { ok: true, move: { from: move.from, to: move.to, san: move.san, color: move.color } };
  }

  undo() {
    const move = this.#game.undo();
    if (move) this.#notify('undo');
    return !!move;
  }

  reset() {
    this.#game.reset();
    this.#initialFen = STANDARD_START;
    this.#notify('reset');
  }

  loadFen(fen) {
    const check = GameSession.validateFen(fen);
    if (!check.ok) return { ok: false, error: check.error };
    try {
      this.#game.load(fen.trim());
    } catch { return { ok: false, error: 'Invalid FEN.' }; }
    this.#initialFen = this.#game.fen();
    this.#notify('load');
    return { ok: true };
  }

  /** Transactional PGN import: commit only after the complete game validates. */
  loadPgn(pgn) {
    if (typeof pgn !== 'string' || !pgn.trim()) return { ok: false, error: 'Invalid or empty PGN.' };
    if (pgn.length > PGN_LIMIT) return { ok: false, error: 'PGN is too large.' };
    let candidate;
    try {
      candidate = new Chess();
      candidate.loadPgn(pgn); // throws on parse or move errors
    } catch {
      return { ok: false, error: 'Invalid PGN.' };
    }
    try {
      const fenHeader = Object.entries(candidate.getHeaders())
        .find(([name]) => name.toLowerCase() === 'fen')?.[1];
      const startFen = fenHeader ?? new Chess().fen();
      new Chess(startFen); // the header itself must describe a legal position
      this.#game = candidate;
      this.#initialFen = startFen;
      this.#notify('loadPgn');
      return { ok: true };
    } catch {
      return { ok: false, error: 'Invalid PGN.' };
    }
  }

  /**
   * Parse typed text input: coordinate 'e2e4' / 'a7a8q', or a SAN-shaped token
   * ('Nf3', 'exd6', 'O-O', 'a8=Q+'). Anything else is not a move at all.
   */
  static parseMove(text) {
    if (typeof text !== 'string') return null;
    const input = text.trim();
    if (!input || input.length > 12) return null;
    const coordinate = input.match(/^([a-h][1-8])[\s\-x]?([a-h][1-8])([qrbnQRBN])?$/);
    if (coordinate) {
      return {
        from: coordinate[1],
        to: coordinate[2],
        ...(coordinate[3] ? { promotion: coordinate[3].toLowerCase() } : {})
      };
    }
    const sanShape = /^(?:O-O(-O)?[+#]?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?)$/;
    if (sanShape.test(input)) return input;
    return null;
  }
}
