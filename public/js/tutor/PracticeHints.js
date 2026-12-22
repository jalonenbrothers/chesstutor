/**
 * Authored practice hint ladder (M4.2.1 P1-B). Fully deterministic and
 * client-side: NO model call, NO network — every level is authored text and
 * source-backed annotations derived from chess.js-verified facts, so the
 * pedagogy is guaranteed to graduate and the answer can never leak before
 * the reveal level.
 *
 *  Level 1 — conceptual nudge: no coordinates, no SAN, no answer text.
 *  Level 2 — targeted clue: verified squares/pieces where available, never
 *            the answer's destination; a stronger text clue in quiet spots.
 *  Level 3 — reveal: a verified mate-in-one SAN, or the engine's advisory
 *            move if a verified analysis exists — always phrased as a
 *            suggestion, never "the best move". Without either, it says so
 *            honestly instead of inventing a candidate.
 */
export function practiceHint({ facts, analysis = null, level }) {
  if (!facts?.legal) {
    return { text: 'I cannot read this position right now — try resetting the board.', squares: [], arrows: [] };
  }
  if (facts.checkmate || facts.stalemate || facts.draw) {
    return {
      text: 'The game has already finished here — set up a new board to keep practising.',
      squares: [],
      arrows: []
    };
  }
  if (level >= 3) return reveal(facts, analysis);
  if (level === 2) return targeted(facts);
  return conceptual(facts);
}

function conceptual(facts) {
  if (facts.mateInOne.length > 0) {
    return { text: 'There is a move here that wins the game on the spot. Look for a check the opponent cannot escape!',
      squares: [], arrows: [] };
  }
  if (facts.inCheck) {
    return { text: 'Your king is in check — that always comes first. Find the safe way out before anything else.',
      squares: [], arrows: [] };
  }
  if (facts.unansweredCaptures.length > 0) {
    return { text: 'One of your pieces can capture something the opponent cannot answer right away. Can you spot it?',
      squares: [], arrows: [] };
  }
  return { text: 'Nothing shouts in this position. Think: which piece could do a better job, closer to the centre?',
    squares: [], arrows: [] };
}

function targeted(facts) {
  if (facts.mateInOne.length > 0) {
    // The attacking pieces, never the destination: discovery is preserved.
    const squares = [...new Set(facts.mateInOne.map(record => record.from))];
    return {
      text: 'The enemy king cannot get away. One of the marked pieces can finish the game — find the check it cannot answer!',
      squares,
      arrows: []
    };
  }
  if (facts.inCheck) {
    return { text: 'Your king is the piece in danger. Look at every way to make it safe: move it, block the check, or take the checker.',
      squares: [], arrows: [] };
  }
  if (facts.unansweredCaptures.length > 0) {
    const squares = [...new Set(facts.unansweredCaptures.map(record => record.to))];
    return {
      text: 'A capture is waiting on a marked square — and the opponent has no legal capture straight back onto it. Check the rest of the board is calm, then take it!',
      squares,
      arrows: []
    };
  }
  return { text: 'A good habit for quiet positions: pick your least useful piece and give it a better job near the centre — and before moving, glance at your king\'s safety.',
    squares: [], arrows: [] };
}

function reveal(facts, analysis) {
  // A chess.js-verified mate-in-one is exact, so it may be revealed plainly.
  if (facts.mateInOne.length > 0) {
    const mate = facts.mateInOne[0];
    return {
      text: `The winning move is ${mate.san} — checkmate! Try it and watch the king run out of answers.`,
      squares: [],
      arrows: [{ type: 'info', from: mate.from, to: mate.to }]
    };
  }
  // A verified engine analysis (same FEN, verified PVs) may offer its move —
  // strictly as one suggestion, never as the proven best move.
  // A verified engine analysis may only speak for the exact position being
  // hinted (defence in depth — callers gate too, this module stays safe alone).
  const advisory = analysis?.ok && analysis.fen === facts.fen
    && Array.isArray(analysis.lines) && analysis.lines.length > 0
    ? analysis.lines[0].pv?.[0]
    : null;
  if (advisory) {
    return {
      text: `One possible idea from the engine: ${advisory.san}. It is a suggestion, not the only move — try it and see what happens!`,
      squares: [],
      arrows: [{ type: 'info', from: advisory.from, to: advisory.to }]
    };
  }
  return {
    text: 'I do not have an exact move to show without an engine calculation, and I will not guess. Press Analyze position if you want the engine\'s suggestion — or trust your own idea and try it on the board!',
    squares: [],
    arrows: []
  };
}
