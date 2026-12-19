/**
 * Deterministic, novice-level English wording for verified facts and
 * engine suggestions. Every sentence template here is authored text driven
 * only by data — no LLM, no random phrasing, no chess-quality judgement:
 * the engine's suggestion is always framed as "one possible move", and the
 * only factual claims come from PositionFacts, which verified them first.
 */

const PIECE_NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

/**
 * Build the teaching text for one analysed position.
 * `facts` comes from positionFacts(fen); `analysis` (optional) is a
 * verified AnalysisService result. Returns
 * { headline, lines: string[], arrows: [], prompt } — all safe for children.
 */
export function teachingFeedback(facts, analysis = null) {
  if (!facts || facts.legal !== true) {
    return {
      headline: 'This position could not be analysed.',
      lines: ['The board state is not a legal chess position.'],
      arrows: [],
      prompt: null
    };
  }

  const lines = [];
  const arrows = [];
  const you = facts.turn === 'w' ? 'White' : 'Black';
  const them = facts.turn === 'w' ? 'Black' : 'White';
  let headline = `${you} to move.`;

  if (facts.checkmate) {
    headline = `Checkmate — ${them} has won.`;
    lines.push('Every legal move is checked away: the game is over.');
    return { headline, lines, arrows: [], prompt: null };
  }
  if (facts.stalemate) {
    headline = 'Stalemate — the game is a draw.';
    lines.push(`${you} has no legal move, but is not in check, so the game ends evenly.`);
    return { headline, lines, arrows: [], prompt: null };
  }
  if (facts.insufficientMaterial) {
    headline = 'Draw — neither side has enough material to give checkmate.';
    return { headline, lines, arrows: [], prompt: null };
  }
  if (facts.draw) {
    headline = 'The game is drawn.';
    return { headline, lines, arrows: [], prompt: null };
  }

  if (facts.inCheck) {
    lines.push(`Careful — ${you}'s king is in check. The next move must answer it.`);
  }

  // Fact 1 (exact): a mate in one exists.
  if (facts.mateInOne.length > 0) {
    const mate = facts.mateInOne[0];
    lines.push(`There is a way to win right now: a mate in one begins with ${mate.san}!`);
    arrows.push({ type: 'warning', from: mate.from, to: mate.to });
    return {
      headline,
      lines,
      arrows,
      prompt: `${you} can end the game with checkmate this move. Can you find the move?`
    };
  }

  // Fact 2 (exact): a piece can be taken without any recapture.
  if (facts.freeCaptures.length > 0) {
    const free = facts.freeCaptures[0];
    lines.push(`${them}'s ${PIECE_NAME[free.captured] ?? 'piece'} on ${free.to} is left hanging: ${free.san} takes it for free.`);
    arrows.push({ type: 'danger', from: free.from, to: free.to });
    return {
      headline,
      lines,
      arrows,
      prompt: `Before your next move, ask: which of ${them}'s pieces is not defended?`
    };
  }

  // Fact 3 (computed, modest): a capture that wins material in exchange.
  if (facts.winningCaptures.length > 0) {
    const win = facts.winningCaptures[0];
    lines.push(`${win.san} wins material here: ${them}'s ${PIECE_NAME[win.captured] ?? 'piece'} is worth more than the ${PIECE_NAME[win.piece] ?? 'piece'} you would give up for it.`);
    arrows.push({ type: 'danger', from: win.from, to: win.to });
    return { headline, lines, arrows, prompt: 'Can you see what Black could take back?' };
  }

  // Advisory only: the engine's top line, validated by AnalysisService.
  if (analysis?.ok && analysis.lines.length > 0) {
    const top = analysis.lines[0];
    const first = top.pv[0];
    if (first) {
      const continuation = top.pv[1] ? ` A possible answer is ${top.pv[1].san}.` : '';
      lines.push(`One possible move is ${first.san}.${continuation}`);
      arrows.push({ type: 'info', from: uciFrom(first.uci), to: uciTo(first.uci) });
      return {
        headline,
        lines,
        arrows,
        prompt: 'Why might that be a useful move? Try it and see what changes.'
      };
    }
  }

  if (facts.inCheck) {
    return { headline, lines, arrows, prompt: 'First get the king out of check — how many ways can you find?' };
  }
  return {
    headline,
    lines: [...lines, 'No check or capture stands out in this quiet position.'],
    arrows: [],
    prompt: 'Look at the centre: which piece would you like to bring closer?'
  };
}

const uciFrom = uci => uci.slice(0, 2);
const uciTo = uci => uci.slice(2, 4);
