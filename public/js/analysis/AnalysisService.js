import { Chess } from 'chess.js';

/**
 * Semantic layer between the raw engine and the UI. Responsibilities, and
 * nothing else:
 *  - validate the FEN, the engine's suggested moves and as much of each PV
 *    as the UI will display (advice from stockfish is advisory, never a
 *    chess.js-verified fact);
 *  - normalise score perspective explicitly: UCI scores are reported from
 *    the side-to-move's viewpoint; this service converts to White's
 *    perspective and keeps the mover-perspective value for auditing;
 *  - keep mate and centipawn scores separate, record search bounds, depth
 *    and elapsed time;
 *  - never grade moves (no best/good/bad labels): that is M4 territory at
 *    the earliest, once fixtures prove classification reliability.
 *
 * The engine client is injected, so the service is unit-testable with
 * scripted engine output and trivially swappable for a PHP-backed engine.
 */
export const PV_VERIFY_DEPTH = 3;

export class AnalysisService {
  #client;
  #chessFactory;
  #pvDepthToVerify;

  constructor({ client, chessFactory = fen => new Chess(fen), pvDepthToVerify = PV_VERIFY_DEPTH } = {}) {
    if (!client) throw new Error('AnalysisService needs an engine client.');
    this.#client = client;
    this.#chessFactory = chessFactory;
    this.#pvDepthToVerify = pvDepthToVerify;
  }

  async analysePosition(fen, { movetimeMs = 250, multipv = 3, signal } = {}) {
    let game;
    try {
      game = this.#chessFactory(fen);
    } catch {
      return { ok: false, error: 'not-a-position', fen };
    }
    const turnAtStart = game.turn();
    const raw = await this.#client.analyze(fen, { movetimeMs, multipv, signal });

    // The engine must answer for exactly the position we asked about.
    if (typeof raw?.fen !== 'string' || raw.fen !== fen) {
      return { ok: false, error: 'engine-position-mismatch', fen };
    }
    return this.verify(raw, turnAtStart);
  }

  /**
   * Turn one raw engine result into a verified, normalised record. Exposed
   * separately for tests that want to feed crafted engine output directly.
   */
  verify(raw, turnAtStart) {
    const fen = raw.fen;
    const lines = [];
    for (const line of raw.lines ?? []) {
      const verified = this.#verifyLine(fen, line, turnAtStart);
      if (verified) lines.push(verified);
    }
    const best = raw.bestmove ? this.#verifyMove(fen, raw.bestmove, turnAtStart) : null;
    return {
      ok: true,
      fen,
      engineVersion: raw.engineVersion ?? null,
      elapsedMs: raw.elapsedMs ?? null,
      turn: turnAtStart,
      best: best,
      lines,
      depth: lines.reduce((acc, line) => Math.max(acc, line.depth ?? 0), 0)
    };
  }

  /** Validate a single UCI move against a throw-away game; null when illegal. */
  #verifyMove(startFen, uci, turnAtStart) {
    const probe = this.#chessFactory(startFen);
    const candidate = toUciObject(uci);
    if (!candidate) return null;
    let move = null;
    try {
      move = probe.move(candidate);
    } catch {
      move = null;
    }
    if (!move) return null;
    return {
      uci: move.lan ?? `${move.from}${move.to}${move.promotion ?? ''}`,
      san: move.san,
      capture: Boolean(move.captured),
      check: probe.isCheck(),
      checkmate: probe.isCheckmate(),
      moverColor: turnAtStart
    };
  }

  /**
   * Validate a PV up to the display depth on a throw-away game; a line whose
   * head move is illegal is dropped, deeper illegal moves truncate the PV.
   * Scores are converted to White's perspective with bounds kept.
   */
  #verifyLine(startFen, line, turnAtStart) {
    const probe = this.#chessFactory(startFen);
    const pv = [];
    let broken = false;
    const limit = Math.min(this.#pvDepthToVerify, (line.pv ?? []).length);
    for (let i = 0; i < limit && !broken; i += 1) {
      const candidate = toUciObject(line.pv[i]);
      if (!candidate) { broken = true; break; }
      try {
        const move = probe.move(candidate);
        pv.push({ uci: move.lan ?? `${move.from}${move.to}${move.promotion ?? ''}`, san: move.san });
      } catch {
        broken = true;
      }
    }
    if (pv.length === 0) return null; // first move already illegal: not an option
    const score = line.score ?? null;
    const bounded = Boolean(score?.lowerbound || score?.upperbound);
    return {
      rank: line.rank,
      scoreWhite: score ? toWhiteScore(score, turnAtStart) : null,
      scoreMover: score ? { ...score, bounded } : null,
      pv,
      pvVerified: pv.length,
      pvWasTruncated: broken,
      depth: line.depth ?? null,
      bounded
    };
  }

  dispose() { this.#client.dispose?.(); }
}

/** 'e2e4' / 'e7e8q' -> {from,to,promotion?}; tolerant of LAN, null when shaped wrong. */
function toUciObject(uci) {
  if (typeof uci !== 'string') return null;
  const from = uci.slice(0, 2);
  const to = uci.slice(2, 4);
  const promotion = uci.slice(4) || undefined;
  if (!/^[a-h][1-8][a-h][1-8]/.test(uci)) return null;
  return { from, to, promotion };
}

/** Centipawns and mate counts switch sign when Black is to move. */
function toWhiteScore(score, turnAtStart) {
  if (!score) return null;
  if (turnAtStart === 'w') return { ...score };
  // White perspective: negate the mover's score (cp symmetric, and a mate
  // count for Black becomes a negative mate score for White).
  return { ...score, value: -score.value };
}
