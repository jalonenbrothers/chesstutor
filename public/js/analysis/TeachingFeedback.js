/**
 * Deterministic, novice-level English wording for verified facts and
 * engine suggestions. Every sentence template here is authored text driven
 * only by data — no LLM, no random phrasing, and no chess-quality
 * judgement anywhere. Statements are scoped to exactly what was verified:
 * a capture with no immediate legal recapture is described as exactly that,
 * never as "free" or "winning", because longer tactics may still lurk.
 * The engine's suggestion is always framed as "one possible move".
 */

const PIECE_NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

/**
 * Build the teaching text for one analysed position.
 * `facts` comes from positionFacts(fen); `analysis` (optional) is a verified
 * AnalysisService result. Returns { headline, lines, arrows, prompt } —
 * all claims either exact or explicitly advisory, always child-friendly.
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
    lines.push('The game is over: every move is answered by check.');
    return { headline, lines, arrows: [], prompt: null };
  }
  if (facts.stalemate) {
    headline = 'Stalemate — the game is a draw.';
    lines.push(`${you}'s king is not in check, but there is no legal move left — the game ends evenly.`);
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

  // Fact (exact): a mate in one exists.
  if (facts.mateInOne.length > 0) {
    const mate = facts.mateInOne[0];
    lines.push(`There is a way to win right now: a mate in one begins with ${mate.san}!`);
    arrows.push({ type: 'warning', from: mate.from, to: mate.to });
    return {
      headline,
      lines,
      arrows,
      prompt: `${you} can end the game with checkmate this move. Can you find it?`
    };
  }

  // Fact (exactly scoped): a capture the opponent cannot immediately answer.
  const unanswered = [];
  if (typeof facts.unansweredCaptures !== 'undefined') unanswered.push(...facts.unansweredCaptures);
  if (typeof facts.freeCaptures !== 'undefined') unanswered.push(...facts.freeCaptures); // legacy name
  if (unanswered.length > 0) {
    const capture = unanswered[0];
    lines.push(`After ${capture.san}, ${them} has no legal immediate capture on ${capture.to} to take the piece straight back. Check the rest of the position before deciding.`);
    arrows.push({ type: 'danger', from: capture.from, to: capture.to });
    return {
      headline,
      lines,
      arrows,
      prompt: 'Still look carefully: are there other threats in the position first?'
    };
  }

  // Advisory only: the engine's top line, validated by AnalysisService.
  if (analysis?.ok && analysis.lines.length > 0) {
    const top = analysis.lines[0];
    const first = top.pv[0];
    if (first) {
      const continuation = top.pv[1] ? ` A possible answer then is ${top.pv[1].san}.` : '';
      lines.push(`One possible move is ${first.san}.${continuation} (An engine suggestion — always look with your own eyes, too.)`);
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
    arrows,
    prompt: 'Look at the centre: which piece would you like to bring closer?'
  };
}

const uciFrom = uci => uci.slice(0, 2);
const uciTo = uci => uci.slice(2, 4);
